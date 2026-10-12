import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { PlanningContext, PlanningBinding } from './types.js';
import { ordinary, read, revision, sha256 } from './artifacts.js';
const marker = '<!-- sofa:overview\n';
const bodyMarker = '<!-- sofa:body -->\n';
export const specificationIndexHeader =
  '# 规格索引\n\n| 规格 | 当前修订 | 最近观测 | 验收范围与结果 | 适用限制 | 任务定义 |\n|---|---|---|---|---|---|\n';
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('概览必须是对象');
  return Object.fromEntries(Object.entries(value));
}
export interface TaskNavigation {
  readonly ticketSetPath: string;
  readonly revision: number;
  readonly specRevision: number;
  readonly specSha256: string;
  readonly runId: string;
  readonly tickets: readonly {
    readonly id: string;
    readonly path: string;
    readonly blockedBy: readonly string[];
  }[];
}
function taskNavigation(value: unknown, specPath: string): TaskNavigation {
  const row = object(value);
  if (
    typeof row.ticketSetPath !== 'string' ||
    row.ticketSetPath !==
      specPath.slice(0, -'.md'.length) + '.tickets/ticket-set.md' ||
    typeof row.specSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(row.specSha256) ||
    typeof row.runId !== 'string' ||
    !Number.isSafeInteger(row.revision) ||
    Number(row.revision) < 1 ||
    !Number.isSafeInteger(row.specRevision) ||
    Number(row.specRevision) < 1 ||
    !Array.isArray(row.tickets) ||
    !row.tickets.length
  )
    throw new Error('概览任务元数据无效');
  const tickets = row.tickets.map((value: unknown) => {
    const ticket = object(value);
    if (
      typeof ticket.id !== 'string' ||
      typeof ticket.path !== 'string' ||
      ticket.path !==
        specPath.slice(0, -'.md'.length) +
          '.tickets/tickets/' +
          ticket.id +
          '.md' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(ticket.id) ||
      !Array.isArray(ticket.blockedBy) ||
      !ticket.blockedBy.every((id: unknown) => typeof id === 'string')
    )
      throw new Error('概览任务成员无效');
    return {
      id: ticket.id,
      path: ticket.path,
      blockedBy: ticket.blockedBy,
    };
  });
  return {
    ticketSetPath: row.ticketSetPath,
    revision: Number(row.revision),
    specRevision: Number(row.specRevision),
    specSha256: row.specSha256,
    runId: row.runId,
    tickets,
  };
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
  planningStatus: 'success' | 'fail' | 'unknown';
  summary: string;
  runId: string;
  decomposition?: TaskNavigation;
};
export function parseOverview(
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
    (row.planningStatus !== 'success' &&
      row.planningStatus !== 'fail' &&
      row.planningStatus !== 'unknown') ||
    ['title', 'scope', 'acceptance', 'summary', 'runId'].some(
      (name) => typeof row[name] !== 'string',
    ) ||
    ['observedAt', 'baseline'].some(
      (name) => row[name] !== null && typeof row[name] !== 'string',
    )
  )
    throw new Error('概览元数据无效或规格目标冲突');
  if (row.decomposition !== undefined)
    row.decomposition = taskNavigation(row.decomposition, specPath);
  // 已逐项验证 Overview 的字段；正文原样保留，规划不改写已有执行观察。
  return { meta: row as Overview, body: text.slice(body + bodyMarker.length) };
}
export function overviewPage(
  meta: Overview,
  body: string,
  hash: string,
): string {
  const stale =
    meta.currentRevision !== meta.revision
      ? '\n\n当前规格 revision 已改变；以上执行观察对应旧定义。'
      : '';
  const tasks = meta.decomposition;
  const base = meta.specPath.slice(0, -'spec.md'.length);
  const taskText = tasks
    ? `\n\n[任务集合](${tasks.ticketSetPath.slice(base.length)}) · revision ${tasks.revision} · 规格 revision ${tasks.specRevision} · 定义已登记，尚未实施或验收${tasks.specSha256 !== hash ? '；规格已改变，需重新拆分' : ''}\n\n` +
      tasks.tickets
        .map(
          (ticket) =>
            `- [${ticket.id}](${ticket.path.slice(base.length)})；前置任务：${ticket.blockedBy.join('、') || '无'}`,
        )
        .join('\n')
    : '';
  return `${marker}${JSON.stringify(meta, null, 2)}\n-->\n\n# ${meta.title}\n\n[规格定义](spec.md) · revision ${meta.currentRevision}\n\n规划：${meta.planningStatus} · ${meta.summary}\n\n观测时间：${meta.observedAt ?? '尚未形成执行观察'}；代码基线：${meta.baseline ?? '尚未观测'}\n\n验收：${meta.acceptance}；范围：${meta.scope}${stale}${taskText}\n\n${bodyMarker}${body}`;
}
function cell(text: string): string {
  return text.replaceAll('|', '\\|').replace(/[\r\n]/g, ' ');
}
export async function publicationDocuments(
  context: PlanningContext,
  binding: Pick<PlanningBinding, 'specPath' | 'specKey' | 'overview'>,
  specText: string,
  planning?: { status: 'success' | 'fail'; summary: string },
  decomposition?: TaskNavigation,
  observation?: {
    observedAt: string;
    baseline: string;
    acceptance: string;
    body: string;
  },
) {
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
    planningStatus: planning?.status ?? old?.meta.planningStatus ?? 'unknown',
    summary:
      planning?.summary ??
      old?.meta.summary ??
      '读取已有规格，尚无 planner 事实',
    runId: context.runId,
    ...(old?.meta ?? {}),
  };
  meta.currentRevision = rev;
  meta.title = /^# (.+)$/m.exec(specText)?.[1]?.trim() ?? binding.specKey;
  meta.planningStatus =
    planning?.status ?? old?.meta.planningStatus ?? 'unknown';
  meta.summary =
    planning?.summary ?? old?.meta.summary ?? '读取已有规格，尚无 planner 事实';
  meta.runId = context.runId;
  if (decomposition) meta.decomposition = decomposition;
  if (meta.observedAt === null) meta.revision = rev;
  if (observation) {
    meta.observedAt = observation.observedAt;
    meta.baseline = observation.baseline;
    meta.acceptance = observation.acceptance;
    meta.scope = '整个规格';
    meta.revision = rev;
  }
  const overviewAfter = overviewPage(
    meta,
    observation?.body ??
      old?.body ??
      '尚未形成执行观察。请在实施或复核时整理已有能力和验证证据。\n',
    hash,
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
    specificationIndexHeader +
    rows
      .map(
        (row) =>
          `| [${cell(row.title)}](${row.specKey}/README.md) | ${row.revision} | ${cell(row.meta.observedAt ?? '尚未观测')} | ${cell(row.meta.scope)} / ${cell(row.meta.acceptance)} | ${row.meta.planningStatus === 'fail' ? '规划受阻，尚不能实施' : row.meta.observedAt === null ? '尚未形成执行观察' : row.meta.revision !== row.revision ? '绑定定义已改变' : '—'} | ${row.meta.decomposition ? `[${row.meta.decomposition.tickets.length} 个任务](${row.meta.decomposition.ticketSetPath.slice('specs/'.length)})${row.meta.decomposition.specSha256 !== row.sha256 ? '（规格已改变，需重新拆分）' : '（尚未实施或验收）'}` : '尚未拆分'} |`,
      )
      .join('\n') +
    '\n';

  return { overviewAfter, indexAfter, rows, rev, hash };
}
