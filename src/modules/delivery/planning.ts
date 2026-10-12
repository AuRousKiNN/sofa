import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type {
  AgentGateReport,
  AgentCallContext,
  PlanningTarget,
} from '../../workflow-contract.js';
import { getAgentCall } from '../agents/index.js';
import { planningRepository } from './repository.js';
import { decompositionRepository } from './decomposition-repository.js';
import type { PlanningContext, PlanningBinding } from './types.js';

import {
  read,
  ordinary,
  revision,
  sha256,
  replace,
  publicationError,
} from './artifacts.js';
import { parseOverview, publicationDocuments } from './overview.js';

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
  if (decompositionRepository(context.database.db).published(context.runId))
    throw new Error('本运行已经登记任务集合；修订或处理未完成发布请使用新运行');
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
  const { overviewAfter, indexAfter, rows, rev, hash } =
    await publicationDocuments(context, binding, specText, output);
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
        planningRepository(db).error(saved.id, publicationError(cause)),
      );
    } catch (error) {
      throw new AggregateError([cause, error], '规格发布及错误保存失败', {
        cause: error,
      });
    }
    throw cause;
  }
}
