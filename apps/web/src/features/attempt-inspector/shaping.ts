import { commandResultSchema } from '../../api';
import type { AttemptDetailResponse, CommandDetail } from '../../api';
import {
  EXPLICIT_UNKNOWN,
  asRecord,
  compactShellCommand,
  computeElapsedMs,
  deriveAttemptDomainStatus,
  deriveCommandExecutionStatus,
  extractTopLevelJsonEntries,
  filterEvents,
  formatClockTime,
  formatDurationMs,
  formatJsonText,
  getStatusLabel,
  getStatusTone,
  isAttentionStatus,
  isCommandFailed,
  isProbeCommand,
  isRoleStage,
  nonEmptyString,
  shortCommandLabel,
  tokenizeJsonLines,
} from '../../domain';
import type {
  EventFilterKind,
  MergedEventItem,
  SemanticTone,
} from '../../domain';
import type {
  CommandLogsTabViewModel,
  EventItemViewModel,
  EventsTabViewModel,
  InspectorTabDescriptor,
  InspectorTabId,
  LogCommandOptionViewModel,
  ModelTabViewModel,
  OutputTabViewModel,
  RawJsonTabViewModel,
} from './contracts';

export { tryParseAgentRecord } from './shaping-agent';
export { shapeInspectorHeader, shapePinnedErrorBanner } from './shaping-header';
export { shapeModelTab } from './shaping-model';
export { shapeOutputTab } from './shaping-output';

const TAB_LABELS: Readonly<Record<InspectorTabId, string>> = {
  output: '产出与证据',
  events: '事件流',
  model: '模型与提示词',
  logs: '命令日志',
  json: '原始 JSON',
};

const TAB_ORDER: readonly InspectorTabId[] = [
  'output',
  'events',
  'model',
  'logs',
  'json',
];

function extractEventArguments(item: MergedEventItem): unknown {
  const details = asRecord(item.details);
  if (details && details.arguments !== undefined) {
    return details.arguments;
  }
  if (details) {
    for (const field of ['command', 'query', 'prompt', 'changes', 'path']) {
      if (details[field] !== undefined) {
        return { [field]: details[field] };
      }
    }
  }
  return item.inputSummary;
}

function formatEventArguments(item: MergedEventItem): string {
  const args = extractEventArguments(item);
  if (args === null || args === undefined) return EXPLICIT_UNKNOWN;
  if (typeof args === 'string') return args;
  return formatJsonText(args);
}

function eventBadgeText(item: MergedEventItem): string {
  if (item.kind === 'collaboration') return 'agent';
  if (item.failed) {
    return item.exitCode !== null && item.exitCode !== 0
      ? `exit ${item.exitCode}`
      : 'fail';
  }
  if (item.name === 'commandExecution') return 'cmd';
  if (item.name === 'fileChange') return 'file';
  if (item.name === 'webSearch') return 'web';
  if (item.name === 'imageView' || item.name === 'imageGeneration') {
    return 'img';
  }
  return item.name;
}

function eventPreviewText(item: MergedEventItem): string {
  if (item.kind === 'collaboration') {
    const summary = nonEmptyString(item.inputSummary);
    if (summary && summary !== item.phase) {
      return `${item.name} · ${summary}`;
    }
    return item.status ? `${item.name} · ${item.status}` : item.name;
  }
  const compacted = compactShellCommand(item.inputSummary);
  return compacted || item.name;
}

function eventStatusTone(item: MergedEventItem): SemanticTone {
  if (item.failed) return 'danger';
  if (item.phase === 'started') return 'info';
  if (item.status === 'completed' || item.phase === 'completed') {
    return 'success';
  }
  return getStatusTone(item.status);
}

/** 构造 Tab 2「事件流」ViewModel。 */
export function shapeEventsTab({
  mergedEvents,
  filter,
  q,
  expandedKeys,
  highlightedRowKey,
}: {
  readonly mergedEvents: readonly MergedEventItem[];
  readonly filter: EventFilterKind;
  readonly q: string;
  readonly expandedKeys: ReadonlySet<string>;
  readonly highlightedRowKey: string | null;
}): EventsTabViewModel {
  const filtered = filterEvents(mergedEvents, filter, q);
  const firstFailedItem = filtered.items.find((item) => item.failed) ?? null;

  const items: EventItemViewModel[] = filtered.items.map((item) => ({
    ...item,
    statusTone: eventStatusTone(item),
    badgeText: eventBadgeText(item),
    previewText: eventPreviewText(item),
    durationLabel:
      item.durationMs !== null
        ? formatDurationMs(item.durationMs)
        : formatClockTime(item.completedAt ?? item.observedAt),
    observedTimeLabel: formatClockTime(item.observedAt),
    expanded: expandedKeys.has(item.rowKey),
    formattedArguments: formatEventArguments(item),
    rawJson: formatJsonText(item.rawEvents),
  }));

  return {
    items,
    totalMergedCount: mergedEvents.length,
    counts: filtered.counts,
    filter,
    q,
    firstFailedId: filtered.firstFailedId,
    firstFailedRowKey: firstFailedItem?.rowKey ?? null,
    highlightedRowKey,
    expandedKeys,
  };
}

/** 构造命令日志选择器选项列表（含退出码、耗时、显式执行状态与探针标记）。 */
export function shapeLogCommandOptions(
  commands: readonly CommandDetail[],
): LogCommandOptionViewModel[] {
  return commands.map((cmd) => {
    const parsedResult = commandResultSchema.safeParse(cmd.result);
    const rawExitCode = asRecord(cmd.result)?.exitCode;
    const exitCode = parsedResult.success
      ? parsedResult.data.exitCode
      : typeof rawExitCode === 'number' && Number.isFinite(rawExitCode)
        ? rawExitCode
        : null;
    const args = Array.isArray(cmd.args)
      ? cmd.args.filter((item): item is string => typeof item === 'string')
      : [];
    const durationMs = computeElapsedMs({
      startedAt: cmd.startedAt,
      endedAt: cmd.endedAt,
    });
    const status = deriveCommandExecutionStatus(cmd);
    return {
      id: cmd.id,
      label: shortCommandLabel(cmd),
      name: cmd.name,
      commandLine: [cmd.command, ...args].join(' ').trim(),
      exitCode,
      durationMs,
      durationLabel: formatDurationMs(durationMs),
      status,
      statusTone: getStatusTone(status),
      statusLabel: getStatusLabel(status),
      failed: isCommandFailed(cmd),
      isProbe: isProbeCommand(cmd),
    };
  });
}

/** 构造 Tab 5「原始 JSON」ViewModel。 */
export function shapeRawJsonTab({
  detail,
  collapsedKeys,
}: {
  readonly detail: AttemptDetailResponse;
  readonly collapsedKeys: ReadonlySet<string>;
}): RawJsonTabViewModel {
  const formatted = formatJsonText(detail);
  return {
    formatted,
    lines: tokenizeJsonLines(formatted),
    topLevelEntries: extractTopLevelJsonEntries(formatted),
    collapsedKeys,
  };
}

/** 计算五个水平 Tab 的描述、实时计数、失败徽章与禁用态。 */
export function computeInspectorTabs({
  detail,
  output,
  mergedEvents,
  model,
  activeTab,
}: {
  readonly detail: AttemptDetailResponse;
  readonly output: OutputTabViewModel;
  readonly mergedEvents: readonly MergedEventItem[];
  readonly model: ModelTabViewModel | null;
  readonly activeTab: InspectorTabId;
}): InspectorTabDescriptor[] {
  const attemptStatus = deriveAttemptDomainStatus(
    detail.stage.key,
    detail.attempt,
  );
  const failedEventsCount = mergedEvents.filter((item) => item.failed).length;
  const failedCommandsCount = detail.attempt.commands.filter((cmd) =>
    isCommandFailed(cmd),
  ).length;
  const isRunningRole =
    attemptStatus === 'running' && isRoleStage(detail.stage.key);

  const outputHasFailure =
    isAttentionStatus(attemptStatus) ||
    (output.kind === 'builder' && output.hasViolations) ||
    (output.kind === 'quality' && output.passed === false);

  return TAB_ORDER.map((id) => {
    switch (id) {
      case 'output':
        return {
          id,
          label: TAB_LABELS[id],
          count: null,
          hasFailure: outputHasFailure,
          disabled: false,
          active: activeTab === id,
        };
      case 'events':
        return {
          id,
          label: TAB_LABELS[id],
          count: mergedEvents.length,
          hasFailure: failedEventsCount > 0,
          disabled: mergedEvents.length === 0 && !isRunningRole,
          active: activeTab === id,
        };
      case 'model':
        return {
          id,
          label: TAB_LABELS[id],
          count: null,
          hasFailure: false,
          disabled: model === null,
          active: activeTab === id,
        };
      case 'logs':
        return {
          id,
          label: TAB_LABELS[id],
          count: detail.attempt.commands.length,
          hasFailure: failedCommandsCount > 0,
          disabled: detail.attempt.commands.length === 0,
          active: activeTab === id,
        };
      case 'json':
        return {
          id,
          label: TAB_LABELS[id],
          count: null,
          hasFailure: false,
          disabled: false,
          active: activeTab === id,
        };
      default: {
        const _exhaustive: never = id;
        return _exhaustive;
      }
    }
  });
}

export type { CommandLogsTabViewModel };
