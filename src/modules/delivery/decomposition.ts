import { mkdir, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseDocument } from 'yaml';
import type {
  AgentCallContext,
  AgentGateReport,
  DecompositionTarget,
} from '../../workflow-contract.js';
import { getAgentCall } from '../agents/index.js';
import {
  ordinary,
  read,
  replace,
  revision,
  sha256,
  publicationError,
} from './artifacts.js';
import { parseOverview, publicationDocuments } from './overview.js';
import { planningRepository } from './repository.js';
import { decompositionRepository } from './decomposition-repository.js';
import type {
  PlanningContext,
  DecompositionBinding,
  TaskDefinition,
} from './types.js';
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('拆分元数据必须是对象');
  return Object.fromEntries(Object.entries(value));
}
function metadata(text: string): Record<string, unknown> {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  if (front === undefined) throw new Error('任务定义缺少 YAML frontmatter');
  const document = parseDocument(front, { uniqueKeys: true, stringKeys: true });
  if (document.errors.length || document.warnings.length)
    throw new Error('任务 YAML 元数据无效', {
      cause: document.errors[0] ?? document.warnings[0],
    });
  const parsed: unknown = document.toJS({ maxAliasCount: 0 });
  const row = object(parsed);
  if (row.schema_version !== 1 || row.revision !== revision(text))
    throw new Error('任务定义需要 schema_version: 1 和正整数 revision');
  return row;
}
function strings(value: unknown, name: string): string[] {
  if (
    !Array.isArray(value) ||
    !value.every(
      (item: unknown) =>
        typeof item === 'string' && item.trim().length && !item.includes('\0'),
    )
  )
    throw new Error(`${name} 必须是非空字符串数组`);
  const result = value.map((item: unknown) => {
    if (typeof item !== 'string') throw new Error(`${name} 包含非文本项`);
    return item;
  });
  if (new Set(result).size !== result.length)
    throw new Error(`${name} 存在重复项`);
  return result;
}
async function snapshot(
  root: string,
  directory: string,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  if ((await ordinary(root, join(root, directory))) === null) return result;
  async function scan(path: string) {
    for (const name of (await readdir(join(root, path))).sort()) {
      const child = `${path}/${name}`;
      const kind = await ordinary(root, join(root, child));
      if (kind === 'directory') await scan(child);
      else if (kind === 'file' && name.endsWith('.md')) {
        const text = await read(root, join(root, child));
        if (text !== null) result[child] = text;
      }
    }
  }
  await scan(directory);
  return result;
}
export async function prepareDecomposition(
  context: PlanningContext,
  target: DecompositionTarget,
): Promise<DecompositionBinding> {
  context.signal.throwIfAborted();
  const row = object(target);
  const specPath = row.spec;
  const match =
    typeof specPath === 'string'
      ? /^specs\/([A-Za-z0-9][A-Za-z0-9._-]*)\/spec\.md$/.exec(specPath)
      : null;
  if (
    Object.keys(row).length !== 1 ||
    !match?.[1] ||
    typeof specPath !== 'string'
  )
    throw new Error('拆分规格必须使用 specs/<spec_key>/spec.md');
  const specKey = match[1];
  const outputDirectory = `specs/${specKey}/spec.tickets`;
  const repo = decompositionRepository(context.database.db);
  const saved = repo.binding(context.runId);
  if (
    saved &&
    (saved.projectId !== context.projectId ||
      saved.workspacePath !== context.workspacePath ||
      saved.specPath !== specPath ||
      saved.outputDirectory !== outputDirectory)
  )
    throw new Error('同一运行 ID 不能改变拆分目标；请使用新运行');
  if (repo.published(context.runId))
    throw new Error('本运行已经登记任务集合；修订或处理未完成发布请使用新运行');
  const specText = await read(
    context.workspacePath,
    join(context.workspacePath, specPath),
  );
  if (!specText?.trim())
    throw new Error('拆分规格不存在或为空；新工作树只包含所选提交中的资料');
  revision(specText);
  if (saved && saved.specSha256 !== sha256(specText))
    throw new Error('绑定规格在运行之外改变；请使用新运行');
  const kind = await ordinary(
    context.workspacePath,
    join(context.workspacePath, outputDirectory),
  );
  if (kind !== null && kind !== 'directory')
    throw new Error('任务输出必须是目录');
  const originals = await snapshot(context.workspacePath, outputDirectory);
  const overview = await read(
    context.workspacePath,
    join(context.workspacePath, 'specs', specKey, 'README.md'),
  );
  if (overview !== null) parseOverview(overview, specPath);
  const index = await read(
    context.workspacePath,
    join(context.workspacePath, 'specs/README.md'),
  );
  context.signal.throwIfAborted();
  if (!saved)
    context.database.transaction((db) =>
      decompositionRepository(db).bind({
        runId: context.runId,
        projectId: context.projectId,
        workspacePath: context.workspacePath,
        specPath,
        specSha256: sha256(specText),
        outputDirectory,
      }),
    );
  await mkdir(join(context.workspacePath, outputDirectory), {
    recursive: true,
  });
  return Object.freeze({
    specPath,
    specKey,
    specText,
    outputDirectory,
    ticketSetPath: `${outputDirectory}/ticket-set.md`,
    originals,
    overview,
    index,
  });
}
function readyOutput(input: unknown, binding: DecompositionBinding): string[] {
  const row = object(input);
  if (row.status !== 'success' || row.outcome !== 'ready')
    throw new Error('任务集合只有 success 且 ready 才能登记');
  if (row.ticketSetPath !== binding.ticketSetPath)
    throw new Error('decomposer 改变了宿主绑定的 ticketSetPath');
  if (!Array.isArray(row.artifacts)) throw new Error('拆分输出缺少 artifacts');
  return row.artifacts.map((value: unknown) => {
    const ref = object(value);
    if (
      typeof ref.path !== 'string' ||
      !ref.path.trim() ||
      ref.path.includes('\0')
    )
      throw new Error('拆分工件路径无效');
    return ref.path;
  });
}
function checkRevision(
  binding: DecompositionBinding,
  path: string,
  text: string,
) {
  const original = binding.originals[path];
  const expected =
    original === undefined
      ? 1
      : text === original
        ? revision(original)
        : revision(original) + 1;
  if (revision(text) !== expected)
    throw new Error(`任务定义 revision 应为 ${expected}：${path}`);
}
async function definitions(
  binding: DecompositionBinding,
  context: AgentCallContext,
) {
  const spec = await read(
    context.workspacePath,
    join(context.workspacePath, binding.specPath),
  );
  if (spec !== binding.specText)
    throw new Error('拆分不能改变宿主绑定的规格原文');
  const text = await read(
    context.workspacePath,
    join(context.workspacePath, binding.ticketSetPath),
  );
  if (!text?.trim()) throw new Error('任务集合不存在或为空');
  const set = metadata(text);
  if (set.source_spec !== binding.specPath)
    throw new Error('任务集合 source_spec 与绑定规格不一致');
  const paths = strings(set.tickets, 'tickets');
  if (!paths.length) throw new Error('ready 任务集合至少包含一个任务');
  checkRevision(binding, binding.ticketSetPath, text);
  const after: Record<string, string> = { [binding.ticketSetPath]: text };
  const tickets: TaskDefinition[] = [];
  for (const path of paths) {
    if (
      !path.startsWith(binding.outputDirectory + '/tickets/') ||
      !/^specs\/[A-Za-z0-9][A-Za-z0-9._-]*\/spec\.tickets\/tickets\/[A-Za-z0-9][A-Za-z0-9._-]*\.md$/.test(
        path,
      )
    )
      throw new Error(`任务成员必须在绑定 tickets 目录：${path}`);
    const definition = await read(
      context.workspacePath,
      join(context.workspacePath, path),
    );
    if (!definition?.trim()) throw new Error(`任务工件不存在或为空：${path}`);
    const row = metadata(definition);
    const id = row.id;
    if (
      typeof id !== 'string' ||
      !id.startsWith(binding.specKey + '_') ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(
        id.slice(binding.specKey.length + 1),
      ) ||
      path !== `${binding.outputDirectory}/tickets/${id}.md`
    )
      throw new Error(
        `任务完整 ID 必须是 <spec_key>_<局部标识>，文件名与 ID 一致：${path}`,
      );
    if (
      (row.kind !== 'behavior' &&
        row.kind !== 'refactor' &&
        row.kind !== 'integration') ||
      (row.profile !== 'standard' && row.profile !== 'critical')
    )
      throw new Error(`任务 kind/profile 无效：${id}`);
    checkRevision(binding, path, definition);
    const before = binding.originals[path];
    if (before !== undefined && metadata(before).id !== id)
      throw new Error(`修订不能改变任务 ID：${path}`);
    tickets.push({
      id,
      path,
      revision: revision(definition),
      sha256: sha256(definition),
      kind: row.kind,
      profile: row.profile,
      blockedBy: strings(row.blocked_by, 'blocked_by'),
      requirements: strings(row.requirements, 'requirements'),
    });
    after[path] = definition;
  }
  const graph = new Map(tickets.map((ticket) => [ticket.id, ticket.blockedBy]));
  if (graph.size !== tickets.length) throw new Error('任务 ID 重复');
  for (const ticket of tickets)
    for (const id of ticket.blockedBy)
      if (!graph.has(id)) throw new Error(`未知前置任务：${id}`);
  const visiting = new Set<string>(),
    visited = new Set<string>();
  function visit(id: string) {
    if (visiting.has(id)) throw new Error(`任务依赖循环或自依赖：${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const blocker of graph.get(id) ?? []) visit(blocker);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of graph.keys()) visit(id);
  context.signal.throwIfAborted();
  tickets.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  return { revision: revision(text), sha256: sha256(text), tickets, after };
}
export async function decompositionGate(
  binding: DecompositionBinding,
  output: unknown,
  context: AgentCallContext,
): Promise<AgentGateReport> {
  try {
    const refs = readyOutput(output, binding).map((path) =>
      resolve(context.workspacePath, path),
    );
    const payload = await definitions(binding, context);
    const report = join(context.reportDirectory, 'decomposer.md');
    for (const path of [
      report,
      ...Object.keys(payload.after).map((path) =>
        join(context.workspacePath, path),
      ),
    ])
      if (!refs.includes(path))
        throw new Error(`artifacts 缺少绑定工件：${path}`);
    for (const path of new Set([...refs, report])) {
      const root = path.startsWith(dirname(context.reportDirectory) + '/')
        ? dirname(context.reportDirectory)
        : context.workspacePath;
      if (!(await read(root, path))?.trim())
        throw new Error(`工件不存在或为空：${path}`);
    }
    context.signal.throwIfAborted();
    return { violations: [] };
  } catch (cause) {
    if (context.signal.aborted) throw cause;
    return {
      violations: [cause instanceof Error ? cause.message : String(cause)],
    };
  }
}
export async function publishDecomposition(
  context: PlanningContext,
  binding: DecompositionBinding,
  callId: number,
): Promise<void> {
  context.signal.throwIfAborted();
  const call = getAgentCall(context.database, callId);
  if (
    !call ||
    call.role !== 'decomposer' ||
    call.projectId !== context.projectId ||
    call.runId !== context.runId ||
    call.hostProcessId !== context.hostProcessId ||
    call.workspacePath !== context.workspacePath ||
    !call.evidenceComplete ||
    call.status !== 'success'
  )
    throw new Error('任务登记需要本次已完成且事实完整的 decomposer 调用');
  const callContext = {
    workspacePath: context.workspacePath,
    reportDirectory: join(call.directory, 'reports'),
    handoffDirectory: join(call.directory, 'handoff'),
    signal: context.signal,
  };
  const gate = await decompositionGate(binding, call.output, callContext);
  if (gate.violations.length)
    throw new Error(`任务集合无法登记：${gate.violations.join('；')}`);
  const payload = await definitions(binding, callContext);
  const specRevision = revision(binding.specText),
    specSha256 = sha256(binding.specText);
  const { overviewAfter, indexAfter, rows } = await publicationDocuments(
    context,
    binding,
    binding.specText,
    undefined,
    {
      ticketSetPath: binding.ticketSetPath,
      revision: payload.revision,
      specRevision,
      specSha256,
      runId: context.runId,
      tickets: payload.tickets,
    },
  );
  const saved = context.database.transaction((db) =>
    decompositionRepository(db).register({
      runId: context.runId,
      hostProcessId: context.hostProcessId,
      callId,
      projectId: context.projectId,
      workspacePath: context.workspacePath,
      specPath: binding.specPath,
      ticketSetPath: binding.ticketSetPath,
      revision: payload.revision,
      specRevision,
      specSha256,
      state: 'registered',
      contents: JSON.stringify({
        definitionsBefore: JSON.stringify(binding.originals),
        definitionsAfter: JSON.stringify(payload.after),
        payload: JSON.stringify(payload),
        overviewBefore: binding.overview,
        overviewAfter,
        indexBefore: binding.index,
        indexAfter,
      }),
      recordedAt: new Date().toISOString(),
    }),
  );
  try {
    for (const [path, text] of Object.entries({
      [binding.specPath]: binding.specText,
      ...payload.after,
    }))
      if (
        (await read(
          context.workspacePath,
          join(context.workspacePath, path),
        )) !== text
      )
        throw new Error(`定义在登记后改变，停止发布：${path}`);
    await replace(
      context,
      join(context.workspacePath, 'specs', binding.specKey, 'README.md'),
      binding.overview,
      overviewAfter,
    );
    context.database.transaction((db) =>
      decompositionRepository(db).progress(saved.id, 'overview-written'),
    );
    await replace(
      context,
      join(context.workspacePath, 'specs/README.md'),
      binding.index,
      indexAfter,
    );
    context.signal.throwIfAborted();
    context.database.transaction((db) => {
      const repo = decompositionRepository(db);
      repo.index({
        projectId: context.projectId,
        workspacePath: context.workspacePath,
        specKey: binding.specKey,
        specPath: binding.specPath,
        ticketSetPath: binding.ticketSetPath,
        revision: payload.revision,
        specRevision,
        specSha256,
        contents: JSON.stringify({
          revision: payload.revision,
          sha256: payload.sha256,
          tickets: payload.tickets,
        }),
      });
      planningRepository(db).index(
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
        decompositionRepository(db).error(saved.id, publicationError(cause)),
      );
    } catch (error) {
      throw new AggregateError([cause, error], '任务发布及错误保存失败', {
        cause: error,
      });
    }
    throw cause;
  }
}
