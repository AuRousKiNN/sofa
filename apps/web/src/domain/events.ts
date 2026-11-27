import type {
  AttemptId,
  EventKind,
  EventPhase,
  EventRow,
} from '../api/schemas';
import {
  asRecord,
  compactShellCommand,
  knownNonNegativeNumber,
  nonEmptyString,
  parseTimestampMs,
} from './format';

export type EventFilterKind = 'all' | 'tool' | 'collaboration' | 'failed';

export interface MergedEventItem {
  readonly rowKey: string;
  readonly id: number;
  readonly latestEventId: number;
  readonly attemptId: AttemptId;
  readonly stage: string;
  readonly round: number;
  readonly attempt: number;
  readonly kind: EventKind;
  readonly phase: EventPhase;
  readonly threadId: string | null;
  readonly turnId: string | null;
  readonly itemId: string | null;
  readonly name: string;
  readonly status: string | null;
  readonly observedAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly durationMs: number | null;
  readonly exitCode: number | null;
  readonly failed: boolean;
  readonly inputSummary: string | null;
  readonly resultSummary: string | null;
  readonly subagentAction: string | null;
  readonly details: unknown;
  readonly rawEvents: readonly EventRow[];
}

export interface EventFilterCounts {
  readonly all: number;
  readonly tool: number;
  readonly collaboration: number;
  readonly failed: number;
}

export interface FilteredEventsResult {
  readonly items: readonly MergedEventItem[];
  readonly counts: EventFilterCounts;
  readonly firstFailedId: number | null;
}

/** 从事件 details 中提取整数退出码（缺失或非数字返回 null）。 */
export function extractEventExitCode(details: unknown): number | null {
  const rec = asRecord(details);
  if (!rec) return null;
  const code = rec.exitCode;
  return typeof code === 'number' && Number.isFinite(code) ? code : null;
}

/** 判定事件是否失败（status 为 failed/interrupted 或数值型 exitCode 非 0）。 */
export function isEventFailed(event: {
  readonly status: string | null;
  readonly details: unknown;
}): boolean {
  if (event.status === 'failed' || event.status === 'interrupted') {
    return true;
  }
  const exitCode = extractEventExitCode(event.details);
  return exitCode !== null && exitCode !== 0;
}

function mergeDetails(existing: unknown, incoming: unknown): unknown {
  const left = asRecord(existing);
  const right = asRecord(incoming);
  if (left && right) {
    return { ...left, ...right };
  }
  return incoming ?? existing;
}

function computeEventDurationMs(
  startedAt: string | null,
  completedAt: string | null,
  details: unknown,
): number | null {
  const reported = knownNonNegativeNumber(asRecord(details)?.durationMs);
  if (reported !== null) return reported;
  const start = parseTimestampMs(startedAt);
  const end = parseTimestampMs(completedAt);
  if (start === null || end === null) return null;
  return Math.max(0, end - start);
}

function extractSubagentAction(event: EventRow): string | null {
  if (event.kind !== 'collaboration') return null;
  const detailAction = nonEmptyString(asRecord(event.details)?.action);
  return detailAction ?? nonEmptyString(event.name) ?? event.phase;
}

interface MutableMergedEvent {
  rowKey: string;
  id: number;
  latestEventId: number;
  attemptId: AttemptId;
  stage: string;
  round: number;
  attempt: number;
  kind: EventKind;
  phase: EventPhase;
  threadId: string | null;
  turnId: string | null;
  itemId: string | null;
  name: string;
  status: string | null;
  observedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  inputSummary: string | null;
  resultSummary: string | null;
  subagentAction: string | null;
  details: unknown;
  rawEvents: EventRow[];
}

function createEntry(rowKey: string, event: EventRow): MutableMergedEvent {
  const fallbackName =
    event.kind === 'collaboration' ? 'subAgentActivity' : 'tool';
  return {
    rowKey,
    id: event.id,
    latestEventId: event.id,
    attemptId: event.attemptId,
    stage: event.stage,
    round: event.round,
    attempt: event.attempt,
    kind: event.kind,
    phase: event.phase,
    threadId: event.threadId,
    turnId: event.turnId,
    itemId: event.itemId,
    name: nonEmptyString(event.name) ?? fallbackName,
    status: event.status,
    observedAt: event.observedAt,
    startedAt:
      event.startedAt ?? (event.phase === 'started' ? event.observedAt : null),
    completedAt:
      event.completedAt ??
      (event.phase === 'completed' ? event.observedAt : null),
    inputSummary: event.inputSummary,
    resultSummary: event.resultSummary,
    subagentAction: extractSubagentAction(event),
    details: event.details,
    rawEvents: [event],
  };
}

/**
 * 合并工具与协作事件流：
 * - tool 按 itemId 合并 started 与 completed（进行中可见、完成后合并为单行、重复通知幂等不翻倍）
 * - itemId 为 null 的 tool 事件保持独立
 * - collaboration 事件独立保留并附带子代理动作与状态
 */
export function mergeEvents(events: readonly EventRow[]): MergedEventItem[] {
  const sorted = [...events].sort((a, b) => a.id - b.id);
  const seenIds = new Set<number>();
  const entries = new Map<string, MutableMergedEvent>();

  for (const event of sorted) {
    if (seenIds.has(event.id)) continue;
    seenIds.add(event.id);

    const hasToolItemId =
      event.kind === 'tool' && event.itemId !== null && event.itemId.length > 0;
    const rowKey = hasToolItemId
      ? `tool:${event.attemptId}:${event.itemId}`
      : `row:${event.id}`;

    const existing = entries.get(rowKey);
    if (!existing) {
      entries.set(rowKey, createEntry(rowKey, event));
      continue;
    }

    existing.latestEventId = Math.max(existing.latestEventId, event.id);
    existing.rawEvents.push(event);
    if (event.phase === 'started') {
      existing.startedAt ??= event.startedAt ?? event.observedAt;
      existing.inputSummary ??= event.inputSummary;
      if (existing.phase !== 'completed') {
        existing.status = event.status ?? existing.status;
        existing.details = mergeDetails(existing.details, event.details);
      }
      continue;
    }

    // completed 到达：合并并保留先前的 startedAt，重复 completed 幂等更新
    existing.phase = 'completed';
    existing.observedAt = event.observedAt;
    existing.startedAt = existing.startedAt ?? event.startedAt;
    existing.completedAt = event.completedAt ?? event.observedAt;
    existing.status = event.status ?? existing.status;
    existing.inputSummary = event.inputSummary ?? existing.inputSummary;
    existing.resultSummary = event.resultSummary ?? existing.resultSummary;
    existing.details = mergeDetails(existing.details, event.details);
  }

  return [...entries.values()].map((entry) => {
    const exitCode = extractEventExitCode(entry.details);
    const failed = isEventFailed({
      status: entry.status,
      details: entry.details,
    });
    const durationMs = computeEventDurationMs(
      entry.startedAt,
      entry.completedAt,
      entry.details,
    );
    return {
      ...entry,
      durationMs,
      exitCode,
      failed,
    };
  });
}

function matchesEventQuery(item: MergedEventItem, needle: string): boolean {
  if (!needle) return true;
  const candidates = [
    item.name,
    item.status,
    item.inputSummary,
    item.kind === 'tool' ? compactShellCommand(item.inputSummary) : null,
    item.resultSummary,
    item.itemId,
    item.subagentAction,
  ];
  return candidates.some(
    (value) => value !== null && value.toLowerCase().includes(needle),
  );
}

/** 按类型/失败条件与关键词过滤已合并事件流，并输出实时分类计数。 */
export function filterEvents(
  items: readonly MergedEventItem[],
  filter: EventFilterKind,
  q = '',
): FilteredEventsResult {
  let toolCount = 0;
  let collaborationCount = 0;
  let failedCount = 0;

  for (const item of items) {
    if (item.kind === 'tool') toolCount += 1;
    else collaborationCount += 1;
    if (item.failed) failedCount += 1;
  }

  const needle = q.trim().toLowerCase();
  const filtered = items.filter((item) => {
    switch (filter) {
      case 'tool':
        if (item.kind !== 'tool') return false;
        break;
      case 'collaboration':
        if (item.kind !== 'collaboration') return false;
        break;
      case 'failed':
        if (!item.failed) return false;
        break;
      case 'all':
        break;
      default: {
        const _exhaustive: never = filter;
        return _exhaustive;
      }
    }
    return matchesEventQuery(item, needle);
  });

  const firstFailed = filtered.find((item) => item.failed) ?? null;

  return {
    items: filtered,
    counts: {
      all: items.length,
      tool: toolCount,
      collaboration: collaborationCount,
      failed: failedCount,
    },
    firstFailedId: firstFailed?.id ?? null,
  };
}
