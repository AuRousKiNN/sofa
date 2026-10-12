import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type {
  AgentGateReport,
  AgentCallContext,
  PlanningTarget,
} from '../../workflow-contract.js';
import { getAgentCall } from '../agents/index.js';
import { planningRepository } from './repository.js';
import type { PlanningContext, PlanningBinding } from './types.js';

const marker = '<!-- sofa:overview\n';
const bodyMarker = '<!-- sofa:body -->\n';
function absent(cause: unknown): boolean {
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';
}
function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
/** 按组件检查，从执行工作树根开始；不穿过符号链接或非目录父节点。 */
async function ordinary(
  root: string,
  path: string,
): Promise<'file' | 'directory' | null> {
  if (path !== root && !path.startsWith(root + '/'))
    throw new Error('规格资料必须属于执行工作树');
  if (path !== root && (await ordinary(root, dirname(path))) !== 'directory')
    return null;
  let stat;
  try {
    stat = await lstat(path);
  } catch (cause) {
    if (absent(cause)) return null;
    throw cause;
  }
  if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()))
    throw new Error(`规格资料不能使用链接或特殊文件：${path}`);
  if (stat.isDirectory()) return 'directory';
  return 'file';
}
async function read(root: string, path: string): Promise<string | null> {
  const kind = await ordinary(root, path);
  if (kind === null) return null;
  if (kind !== 'file') throw new Error(`规格资料必须是普通文件：${path}`);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error(`规格资料不能使用特殊文件或硬链接：${path}`);
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}
/** 只读取本合同所需的 revision 标量，不解释其他 YAML 业务元数据。 */
function revision(text: string): number {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  const fields = front
    ?.split(/\r?\n/)
    .filter((line) => /^revision\s*:/.test(line));
  const scalar =
    fields?.length === 1
      ? /^revision: *([1-9][0-9]*) *(?:#.*)?$/.exec(fields[0] ?? '')?.[1]
      : undefined;
  const result = Number(scalar);
  if (!Number.isSafeInteger(result) || result < 1)
    throw new Error('规格 YAML frontmatter 需要唯一的正整数 revision 标量');
  return result;
}
function targetPath(target: PlanningTarget): {
  specPath: string;
  specKey: string;
  mode: 'new' | 'revise';
} {
  if (
    !target ||
    typeof target !== 'object' ||
    Array.isArray(target) ||
    Object.keys(target).some((key) => key !== 'specDir' && key !== 'spec') ||
    (target.specDir !== undefined) === (target.spec !== undefined)
  )
    throw new Error('规划必须且只能指定 specDir 或 spec');
  const path =
    target.specDir !== undefined ? `${target.specDir}/spec.md` : target.spec;
  if (typeof path !== 'string') throw new Error('规格目标必须是文本');
  const match = /^specs\/([A-Za-z0-9][A-Za-z0-9._-]*)\/spec\.md$/.exec(path);
  if (!match?.[1])
    throw new Error(
      '规格必须使用 specs/<spec_key>/spec.md；新建目录使用 specs/<spec_key>',
    );
  return {
    specPath: path,
    specKey: match[1],
    mode: target.specDir !== undefined ? 'new' : 'revise',
  };
}
export async function preparePlanning(
  context: PlanningContext,
  target: PlanningTarget,
): Promise<PlanningBinding> {
  context.signal.throwIfAborted();
  const { specPath, specKey, mode } = targetPath(target);
  const repo = planningRepository(context.database.db);
  const saved = repo.binding(context.runId);
  if (
    saved &&
    (saved.projectId !== context.projectId ||
      saved.workspacePath !== context.workspacePath ||
      saved.specPath !== specPath ||
      saved.mode !== mode)
  )
    throw new Error('同一运行 ID 不能改变规划目标；修订其他目标请使用新运行');
  const directory = resolve(context.workspacePath, 'specs', specKey);
  const kind = await ordinary(context.workspacePath, directory);
  if (mode === 'new' && !saved && kind !== null)
    throw new Error(`新规格目录已被占用：specs/${specKey}`);
  const original = await read(
    context.workspacePath,
    join(directory, 'spec.md'),
  );
  if (mode === 'revise' && (original === null || !original.trim()))
    throw new Error('修订规格不存在或为空；新工作树只包含所选提交中的资料');
  if (original !== null) revision(original);
  const latest = repo.latest(context.runId);
  if (latest && (original === null || sha256(original) !== latest.sha256))
    throw new Error('已登记的规格已在运行之外改变；请用新运行修订');
  const overview = await read(
    context.workspacePath,
    join(directory, 'README.md'),
  );
  if (overview !== null) parseOverview(overview, specPath);
  const index = await read(
    context.workspacePath,
    join(context.workspacePath, 'specs/README.md'),
  );
  context.signal.throwIfAborted();
  if (!saved)
    context.database.transaction((db) =>
      planningRepository(db).bind({
        runId: context.runId,
        projectId: context.projectId,
        workspacePath: context.workspacePath,
        specPath,
        mode,
        original,
      }),
    );
  await mkdir(directory, { recursive: true });
  return Object.freeze({
    target,
    specPath,
    specKey,
    original,
    overview,
    index,
  });
}
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('规划结果必须是对象');
  return Object.fromEntries(Object.entries(value));
}
function planningOutput(input: unknown): {
  status: 'success' | 'fail';
  summary: string;
  specPath: string;
  artifacts: string[];
} {
  const row = object(input);
  if (
    (row.status !== 'success' && row.status !== 'fail') ||
    typeof row.summary !== 'string' ||
    !row.summary.trim() ||
    typeof row.specPath !== 'string' ||
    !Array.isArray(row.artifacts)
  )
    throw new Error('规划结果缺少 status、summary、specPath 或 artifacts');
  return {
    status: row.status,
    summary: row.summary,
    specPath: row.specPath,
    artifacts: row.artifacts.map((item: unknown) => {
      const ref = object(item);
      if (
        typeof ref.path !== 'string' ||
        !ref.path.trim() ||
        ref.path.includes('\0')
      )
        throw new Error('规划工件路径无效');
      return ref.path;
    }),
  };
}
/** 可重用的纯核查；失败角色也需满足同样条件才可登记受阻规格。 */
export async function planningGate(
  binding: PlanningBinding,
  output: unknown,
  context: AgentCallContext,
): Promise<AgentGateReport> {
  const violations: string[] = [];
  try {
    const row = planningOutput(output);
    if (row.specPath !== binding.specPath)
      throw new Error('planner 改变了宿主绑定的 specPath');
    const expected = [
      join(context.workspacePath, binding.specPath),
      join(context.reportDirectory, 'planner.md'),
      join(context.handoffDirectory, 'plan.md'),
    ];
    const artifacts = row.artifacts.map((path) =>
      resolve(context.workspacePath, path),
    );
    for (const path of expected)
      if (!artifacts.includes(path))
        throw new Error(`artifacts 缺少绑定工件：${path}`);
    const localRoot = dirname(context.reportDirectory);
    for (const path of new Set([...artifacts, ...expected])) {
      const root = path.startsWith(localRoot + '/')
        ? localRoot
        : context.workspacePath;
      const text = await read(root, path);
      if (!text?.trim()) throw new Error(`工件不存在或为空：${path}`);
    }
    const text = await read(context.workspacePath, expected[0]!);
    if (text === null) throw new Error('绑定规格不存在');
    const actualRevision = revision(text);
    const expectedRevision =
      binding.original === null
        ? 1
        : text === binding.original
          ? revision(binding.original)
          : revision(binding.original) + 1;
    if (actualRevision !== expectedRevision)
      throw new Error(
        `规格 revision 应为 ${expectedRevision}，实际为 ${actualRevision}`,
      );
    if ((await read(localRoot, expected[2]!)) !== text)
      throw new Error('plan.md 交接副本与绑定规格不一致');
    context.signal.throwIfAborted();
  } catch (cause) {
    if (context.signal.aborted) throw cause;
    violations.push(cause instanceof Error ? cause.message : String(cause));
  }
  return { violations };
}
type Overview = {
  version: 1;
  specPath: string;
  title: string;
  revision: number;
  currentRevision: number;
  observedAt: string | null;
  baseline: string | null;
  scope: string;
  acceptance: string;
  planningStatus: 'success' | 'fail';
  summary: string;
  runId: string;
};
function parseOverview(
  text: string,
  specPath: string,
): { meta: Overview; body: string } {
  const end = text.indexOf('\n-->\n');
  const body = text.indexOf(bodyMarker);
  if (!text.startsWith(marker) || end < marker.length || body <= end)
    throw new Error(`概览没有 SOFA 管理标记，拒绝覆盖：${specPath}`);
  const parsed: unknown = JSON.parse(text.slice(marker.length, end));
  const row = object(parsed);
  if (
    row.version !== 1 ||
    row.specPath !== specPath ||
    !Number.isSafeInteger(row.revision) ||
    Number(row.revision) < 1 ||
    !Number.isSafeInteger(row.currentRevision) ||
    Number(row.currentRevision) < 1 ||
    (row.planningStatus !== 'success' && row.planningStatus !== 'fail') ||
    ['title', 'scope', 'acceptance', 'summary', 'runId'].some(
      (name) => typeof row[name] !== 'string',
    ) ||
    ['observedAt', 'baseline'].some(
      (name) => row[name] !== null && typeof row[name] !== 'string',
    )
  )
    throw new Error('概览元数据无效或规格目标冲突');
  // 已逐项验证 Overview 的字段；正文原样保留，规划不改写已有执行观察。
  return { meta: row as Overview, body: text.slice(body + bodyMarker.length) };
}
function overviewPage(meta: Overview, body: string): string {
  const stale =
    meta.currentRevision !== meta.revision
      ? '\n\n当前规格 revision 已改变；以上执行观察对应旧定义。'
      : '';
  return `${marker}${JSON.stringify(meta, null, 2)}\n-->\n\n# ${meta.title}\n\n[规格定义](spec.md) · revision ${meta.currentRevision}\n\n规划：${meta.planningStatus} · ${meta.summary}\n\n观测时间：${meta.observedAt ?? '尚未形成执行观察'}；代码基线：${meta.baseline ?? '尚未观测'}\n\n验收：${meta.acceptance}；范围：${meta.scope}${stale}\n\n${bodyMarker}${body}`;
}
function cell(text: string): string {
  return text.replaceAll('|', '\\|').replace(/[\r\n]/g, ' ');
}
/** 临时文件与目标同目录，发布前核对原内容；角色快照之外执行。 */
async function replace(
  context: PlanningContext,
  path: string,
  before: string | null,
  after: string,
): Promise<void> {
  context.signal.throwIfAborted();
  const actual = await read(context.workspacePath, path);
  if (actual === after) return;
  if (actual !== before)
    throw new Error(`概览或索引在绑定后改变，拒绝覆盖：${path}`);
  const temp = join(dirname(path), '.sofa-' + randomUUID());
  let failure: { cause: unknown } | undefined;
  try {
    const file = await open(temp, 'wx', 0o644);
    try {
      await file.writeFile(after, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    context.signal.throwIfAborted();
    if ((await read(context.workspacePath, path)) !== before)
      throw new Error(`发布前发现文档冲突：${path}`);
    await rename(temp, path);
  } catch (cause) {
    failure = { cause };
  }
  try {
    await unlink(temp);
  } catch (cause) {
    if (!absent(cause)) {
      if (failure)
        throw new AggregateError(
          [failure.cause, cause],
          '文档发布及临时文件收尾失败',
          { cause },
        );
      throw cause;
    }
  }
  if (failure) throw failure.cause;
}
export async function publishPlanning(
  context: PlanningContext,
  binding: PlanningBinding,
  callId: number,
  allowBlocked = false,
): Promise<void> {
  context.signal.throwIfAborted();
  const call = getAgentCall(context.database, callId);
  if (
    !call ||
    call.role !== 'planner' ||
    call.projectId !== context.projectId ||
    call.runId !== context.runId ||
    call.hostProcessId !== context.hostProcessId ||
    call.workspacePath !== context.workspacePath ||
    !call.evidenceComplete ||
    (call.status !== 'success' && !(allowBlocked && call.status === 'fail'))
  )
    throw new Error('规格登记需要本次已完成且事实完整的 planner 调用');
  const output = planningOutput(call.output);
  if ((call.status === 'success') !== (output.status === 'success'))
    throw new Error('planner 终态与业务结果不一致');
  const report = await planningGate(binding, call.output, {
    workspacePath: context.workspacePath,
    reportDirectory: join(call.directory, 'reports'),
    handoffDirectory: join(call.directory, 'handoff'),
    signal: context.signal,
  });
  if (report.violations.length)
    throw new Error(`规格无法登记：${report.violations.join('；')}`);
  const specText = await read(
    context.workspacePath,
    join(context.workspacePath, binding.specPath),
  );
  if (specText === null) throw new Error('登记前规格已消失');
  const rev = revision(specText),
    hash = sha256(specText);
  const old =
    binding.overview === null
      ? null
      : parseOverview(binding.overview, binding.specPath);
  const meta: Overview = {
    version: 1,
    specPath: binding.specPath,
    title: /^# (.+)$/m.exec(specText)?.[1]?.trim() ?? binding.specKey,
    revision: rev,
    currentRevision: rev,
    observedAt: null,
    baseline: null,
    scope: '尚未观测',
    acceptance: '尚未确认',
    planningStatus: output.status,
    summary: output.summary,
    runId: context.runId,
    ...(old?.meta ?? {}),
  };
  meta.currentRevision = rev;
  meta.title = /^# (.+)$/m.exec(specText)?.[1]?.trim() ?? binding.specKey;
  meta.planningStatus = output.status;
  meta.summary = output.summary;
  meta.runId = context.runId;
  if (meta.observedAt === null) meta.revision = rev;
  const overviewAfter = overviewPage(
    meta,
    old?.body ?? '尚未形成执行观察。请在实施或复核时整理已有能力和验证证据。\n',
  );
  const rows: {
    specKey: string;
    specPath: string;
    revision: number;
    sha256: string;
    title: string;
    meta: Overview;
  }[] = [];
  for (const name of (
    await readdir(join(context.workspacePath, 'specs'))
  ).sort()) {
    if (name === binding.specKey) {
      rows.push({
        specKey: name,
        specPath: binding.specPath,
        revision: rev,
        sha256: hash,
        title: meta.title,
        meta,
      });
      continue;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) continue;
    const directory = join(context.workspacePath, 'specs', name);
    if ((await ordinary(context.workspacePath, directory)) !== 'directory')
      continue;
    const text = await read(
      context.workspacePath,
      join(directory, 'README.md'),
    );
    if (text === null) continue;
    const path = `specs/${name}/spec.md`;
    const { meta: other } = parseOverview(text, path);
    const definition = await read(
      context.workspacePath,
      join(directory, 'spec.md'),
    );
    if (definition === null || !definition.trim())
      throw new Error(`索引中的规格不存在或为空：${path}`);
    rows.push({
      specKey: name,
      specPath: path,
      revision: revision(definition),
      sha256: sha256(definition),
      title: other.title,
      meta: other,
    });
  }
  const indexAfter =
    '# 规格索引\n\n| 规格 | 当前修订 | 最近观测 | 验收范围与结果 | 适用限制 |\n|---|---|---|---|---|\n' +
    rows
      .map(
        (row) =>
          `| [${cell(row.title)}](${row.specKey}/README.md) | ${row.revision} | ${cell(row.meta.observedAt ?? '尚未观测')} | ${cell(row.meta.scope)} / ${cell(row.meta.acceptance)} | ${row.meta.planningStatus === 'fail' ? '规划受阻，尚不能实施' : row.meta.observedAt === null ? '尚未形成执行观察' : row.meta.revision !== row.revision ? '绑定定义已改变' : '—'} |`,
      )
      .join('\n') +
    '\n';
  const saved = context.database.transaction((db) =>
    planningRepository(db).register({
      runId: context.runId,
      hostProcessId: context.hostProcessId,
      callId,
      projectId: context.projectId,
      workspacePath: context.workspacePath,
      specPath: binding.specPath,
      revision: rev,
      sha256: hash,
      plannerStatus: output.status,
      state: 'registered',
      contents: JSON.stringify({
        specBefore: binding.original,
        specAfter: specText,
        overviewBefore: binding.overview,
        overviewAfter,
        indexBefore: binding.index,
        indexAfter,
      }),
      recordedAt: new Date().toISOString(),
    }),
  );
  try {
    if (
      (await read(
        context.workspacePath,
        join(context.workspacePath, binding.specPath),
      )) !== specText
    )
      throw new Error('规格在登记后改变，停止更新概览及索引');
    await replace(
      context,
      join(context.workspacePath, 'specs', binding.specKey, 'README.md'),
      binding.overview,
      overviewAfter,
    );
    context.database.transaction((db) =>
      planningRepository(db).progress(saved.id, 'overview-written'),
    );
    await replace(
      context,
      join(context.workspacePath, 'specs/README.md'),
      binding.index,
      indexAfter,
    );
    context.signal.throwIfAborted();
    context.database.transaction((db) => {
      const repo = planningRepository(db);
      repo.index(
        context.projectId,
        context.workspacePath,
        rows.map((row) => ({
          specKey: row.specKey,
          specPath: row.specPath,
          revision: row.revision,
          sha256: row.sha256,
          title: row.title,
        })),
      );
      repo.progress(saved.id, 'indexed');
    });
  } catch (cause) {
    try {
      context.database.transaction((db) =>
        planningRepository(db).error(
          saved.id,
          cause instanceof Error ? cause.message : String(cause),
        ),
      );
    } catch (error) {
      throw new AggregateError([cause, error], '规格发布及错误保存失败', {
        cause: error,
      });
    }
    throw cause;
  }
}
