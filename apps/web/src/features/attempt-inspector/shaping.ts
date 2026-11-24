import {
  acceptanceStageResultSchema,
  agentRecordSchema,
  commandResultSchema,
  implementationCommitResultSchema,
  qualityStageResultSchema,
  reviewBaseResultSchema,
  roleResultSchema,
} from '../../api';
import type {
  AgentRecord,
  AttemptDetail,
  AttemptDetailResponse,
  CommandDetail,
  QualityCheckItem,
  RunDetail,
} from '../../api';
import {
  EXPLICIT_UNKNOWN,
  asRecord,
  compactShellCommand,
  computeElapsedMs,
  deriveAttemptDomainStatus,
  extractAgentExecutionMeta,
  extractContextWindowStats,
  extractTopLevelJsonEntries,
  filterEvents,
  formatClockTime,
  formatDurationMs,
  formatJsonText,
  formatTokens,
  getRoundGateStages,
  getStageLabel,
  getStageMeta,
  getStatusLabel,
  getStatusPresentation,
  getStatusTone,
  isCommandFailed,
  isProbeCommand,
  isRoleStage,
  modelIconPath,
  nonEmptyString,
  parseTimestampMs,
  shortCommandLabel,
  shortId,
  shortSha,
  summarizeUsage,
  toTokenBreakdownRows,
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
  GenericKeyValueEntry,
  InspectorHeaderViewModel,
  InspectorRoleHeaderMeta,
  InspectorTabDescriptor,
  InspectorTabId,
  LogCommandOptionViewModel,
  ModelSettingComparisonRow,
  ModelTabViewModel,
  OutputResultViewModel,
  OutputTabViewModel,
  PinnedErrorBannerViewModel,
  PromptCardId,
  PromptCardViewModel,
  PromptViewMode,
  QualityCheckViewModel,
  RawJsonTabViewModel,
  ReviewAxisViewModel,
  RoundGateStageViewModel,
  SiblingAttemptPill,
} from './contracts';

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

function extractStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string');
}

function tryParseAgentRecord(result: unknown): AgentRecord | null {
  const parsed = agentRecordSchema.safeParse(result);
  return parsed.success ? parsed.data : null;
}

function buildSiblingAttempts(
  detail: AttemptDetailResponse,
  runDetail: RunDetail | null,
): SiblingAttemptPill[] {
  const executionAttemptMap = new Map<string, number>();
  if (runDetail) {
    for (const exec of runDetail.executions) {
      executionAttemptMap.set(exec.id, exec.attempt);
    }
  }
  executionAttemptMap.set(detail.execution.id, detail.execution.attempt);

  const matchingStages = runDetail
    ? runDetail.stages.filter(
        (stage) =>
          stage.id === detail.stage.id ||
          (stage.round === detail.stage.round &&
            stage.key === detail.stage.key),
      )
    : [];

  const attemptsById = new Map<string, AttemptDetail>();
  for (const stage of matchingStages) {
    for (const attempt of stage.attempts) {
      attemptsById.set(attempt.id, attempt);
    }
  }
  attemptsById.set(detail.attempt.id, detail.attempt);

  const sorted = [...attemptsById.values()].sort((a, b) => {
    if (a.attempt !== b.attempt) return a.attempt - b.attempt;
    const ta = parseTimestampMs(a.startedAt) ?? Number.MAX_SAFE_INTEGER;
    const tb = parseTimestampMs(b.startedAt) ?? Number.MAX_SAFE_INTEGER;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });

  return sorted.map((attempt) => {
    const status = deriveAttemptDomainStatus(detail.stage.key, attempt);
    const statusTone = getStatusTone(status);
    const statusLabel = getStatusLabel(status);
    const executionAttempt =
      executionAttemptMap.get(attempt.executionId) ?? null;
    const execText =
      executionAttempt !== null
        ? `E${executionAttempt}`
        : shortId(attempt.executionId);
    return {
      attemptId: attempt.id,
      attemptNumber: attempt.attempt,
      executionId: attempt.executionId,
      executionAttempt,
      status,
      statusTone,
      statusLabel,
      active: attempt.id === detail.attempt.id,
      label: `#${attempt.attempt} · ${execText} · ${statusLabel}`,
    };
  });
}

function shapeRoleHeaderMeta(
  detail: AttemptDetailResponse,
): InspectorRoleHeaderMeta | null {
  const agentRecord = tryParseAgentRecord(detail.attempt.result);
  if (!agentRecord && !isRoleStage(detail.stage.key)) {
    return null;
  }
  if (detail.attempt.result === null) {
    return null;
  }
  const agentMeta = extractAgentExecutionMeta(detail.attempt.result);
  const usageRecord =
    agentRecord?.usage ?? asRecord(detail.attempt.result)?.usage;
  const usageSummary = summarizeUsage(usageRecord);
  const contextWindowStats = extractContextWindowStats(usageRecord);
  const totalTokens = usageSummary?.tokens.total ?? null;
  return {
    agentMeta,
    modelIcon: modelIconPath(agentMeta.model, agentMeta.provider),
    totalTokens,
    totalTokensLabel: formatTokens(totalTokens),
    contextWindowStats,
    simulated: Boolean(agentRecord?.simulated || usageSummary?.simulated),
  };
}

/** 构造固定摘要头 ViewModel。 */
export function shapeInspectorHeader({
  detail,
  runDetail,
  nowMs,
}: {
  readonly detail: AttemptDetailResponse;
  readonly runDetail: RunDetail | null;
  readonly nowMs?: number;
}): InspectorHeaderViewModel {
  const stageMeta = getStageMeta(detail.stage.key);
  const status = deriveAttemptDomainStatus(detail.stage.key, detail.attempt);
  const presentation = getStatusPresentation(status);
  const elapsedMs = computeElapsedMs(
    detail.attempt.startedAt,
    detail.attempt.endedAt,
    status === 'running' ? (nowMs ?? Date.now()) : undefined,
  );
  const parsedReviewBase = reviewBaseResultSchema.safeParse(detail.reviewBase);
  const reviewBaseSha = parsedReviewBase.success
    ? nonEmptyString(parsedReviewBase.data.sha)
    : nonEmptyString(asRecord(detail.reviewBase)?.sha);

  return {
    stageId: detail.stage.id,
    stageKey: detail.stage.key,
    stageLabel: getStageLabel(detail.stage.key),
    stageKind: stageMeta.kind,
    round: detail.stage.round,
    executionId: detail.execution.id,
    executionShortId: shortId(detail.execution.id),
    executionAttempt: detail.execution.attempt,
    attemptId: detail.attempt.id,
    attemptShortId: shortId(detail.attempt.id),
    attemptNumber: detail.attempt.attempt,
    status,
    statusTone: presentation.tone,
    statusLabel: presentation.label,
    statusCategory: presentation.category,
    startedAt: detail.attempt.startedAt,
    endedAt: detail.attempt.endedAt,
    elapsedMs,
    elapsedLabel: formatDurationMs(elapsedMs),
    reviewBaseSha,
    reviewBaseShortSha: reviewBaseSha ? shortSha(reviewBaseSha) : null,
    roleMeta: shapeRoleHeaderMeta(detail),
    siblingAttempts: buildSiblingAttempts(detail, runDetail),
  };
}

/** 构造置顶错误横幅 ViewModel（聚合 attempt.error 与 execution.cleanupErrors）。 */
export function shapePinnedErrorBanner(
  detail: AttemptDetailResponse,
): PinnedErrorBannerViewModel | null {
  const attemptError = nonEmptyString(detail.attempt.error);
  const cleanupErrors = extractStringList(detail.execution.cleanupErrors)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (!attemptError && cleanupErrors.length === 0) {
    return null;
  }

  const parts: string[] = [];
  if (attemptError) {
    parts.push(`尝试错误：${attemptError}`);
  }
  if (cleanupErrors.length > 0) {
    parts.push(
      `清理错误：\n${cleanupErrors.map((err) => `- ${err}`).join('\n')}`,
    );
  }

  return {
    attemptError,
    cleanupErrors,
    copyText: parts.join('\n\n'),
  };
}

function resolveQualityCommandId(
  check: QualityCheckItem,
  index: number,
  commands: readonly CommandDetail[],
  usedCommandIds: Set<string>,
): string | null {
  if (check.stdout) {
    const byStdout = commands.find((cmd) => cmd.stdout === check.stdout);
    if (byStdout) {
      usedCommandIds.add(byStdout.id);
      return byStdout.id;
    }
  }
  if (check.stderr) {
    const byStderr = commands.find((cmd) => cmd.stderr === check.stderr);
    if (byStderr) {
      usedCommandIds.add(byStderr.id);
      return byStderr.id;
    }
  }
  const byIndex = commands[index];
  if (
    byIndex &&
    byIndex.name === check.name &&
    !usedCommandIds.has(byIndex.id)
  ) {
    usedCommandIds.add(byIndex.id);
    return byIndex.id;
  }
  const byName = commands.find(
    (cmd) => cmd.name === check.name && !usedCommandIds.has(cmd.id),
  );
  if (byName) {
    usedCommandIds.add(byName.id);
    return byName.id;
  }
  return null;
}

function shapeGenericEntries(value: unknown): GenericKeyValueEntry[] {
  const record = asRecord(value);
  if (!record) return [];
  return Object.entries(record).map(([key, item]) => {
    let valuePreview: string;
    if (item === null || item === undefined) {
      valuePreview = EXPLICIT_UNKNOWN;
    } else if (typeof item === 'string') {
      valuePreview = item.length > 160 ? `${item.slice(0, 160)}…` : item;
    } else if (typeof item === 'number' || typeof item === 'boolean') {
      valuePreview = String(item);
    } else if (Array.isArray(item)) {
      valuePreview = `[数组 · ${item.length} 项]`;
    } else {
      const serialized = JSON.stringify(item);
      valuePreview =
        serialized.length > 160 ? `${serialized.slice(0, 160)}…` : serialized;
    }
    return { key, valuePreview };
  });
}

function shapeOutputResult({
  detail,
  reviewReportExpanded,
  retroReportExpanded,
}: {
  readonly detail: AttemptDetailResponse;
  readonly reviewReportExpanded: {
    readonly standards: boolean;
    readonly spec: boolean;
  };
  readonly retroReportExpanded: boolean;
}): OutputResultViewModel {
  const { stage, attempt } = detail;
  const isRunning = attempt.status === 'running' || stage.status === 'running';
  const canNavigateToEvents =
    isRoleStage(stage.key) || attempt.status === 'running';
  const canNavigateToLogs = attempt.commands.length > 0;

  if (attempt.result === null || attempt.result === undefined) {
    if (isRunning) {
      return {
        kind: 'running-empty',
        canNavigateToEvents,
        canNavigateToLogs,
      };
    }
    return {
      kind: 'unknown-result',
      isEmpty: true,
      entries: [],
    };
  }

  const agentRecord = tryParseAgentRecord(attempt.result);
  if (agentRecord) {
    if (agentRecord.result === null) {
      if (isRunning) {
        return {
          kind: 'running-empty',
          canNavigateToEvents,
          canNavigateToLogs,
        };
      }
      return {
        kind: 'unknown-result',
        isEmpty: false,
        entries: shapeGenericEntries(attempt.result),
      };
    }

    const parsedRoleResult = roleResultSchema.safeParse(agentRecord.result);
    if (parsedRoleResult.success) {
      const roleData = parsedRoleResult.data;
      switch (roleData.role) {
        case 'reviewer': {
          const buildAxis = (
            axisKey: 'standards' | 'spec',
          ): ReviewAxisViewModel => {
            const axis = roleData[axisKey];
            return {
              key: axisKey,
              label:
                axisKey === 'standards' ? 'Standards（规范）' : 'Spec（规格）',
              summary: axis.summary,
              report: axis.report,
              findings: axis.findings,
              blockingCount: axis.findings.filter((item) => item.blocking)
                .length,
              reportExpanded: reviewReportExpanded[axisKey],
            };
          };
          const status = roleData.approved ? 'approved' : 'rejected';
          return {
            kind: 'reviewer',
            approved: roleData.approved,
            statusTone: getStatusTone(status),
            statusLabel: getStatusLabel(status),
            summary: roleData.summary,
            standards: buildAxis('standards'),
            spec: buildAxis('spec'),
          };
        }
        case 'retro':
          return {
            kind: 'retro',
            report: roleData.report,
            reportExpanded: retroReportExpanded,
          };
        case 'builder':
          return {
            kind: 'builder',
            summary: roleData.summary,
            commitMessage: roleData.commitMessage,
            scopeExtensions: roleData.scopeExtensions,
            remainingIssues: roleData.remainingIssues,
            protectionChecked: agentRecord.protection.checked,
            violations: agentRecord.protection.violations,
            hasViolations: agentRecord.protection.violations.length > 0,
          };
        case 'planner':
          return {
            kind: 'planner',
            summary: roleData.summary,
            issue: roleData.issue,
          };
        case 'decomposer':
          return {
            kind: 'decomposer',
            summary: roleData.summary,
            tasks: roleData.tasks,
          };
        case 'scout':
          return {
            kind: 'scout',
            summary: roleData.summary,
            findings: roleData.findings,
          };
        default: {
          const _exhaustive: never = roleData;
          return _exhaustive;
        }
      }
    }
  }

  if (stage.key === 'quality') {
    const parsedQuality = qualityStageResultSchema.safeParse(attempt.result);
    if (parsedQuality.success) {
      const data = parsedQuality.data;
      const usedCommandIds = new Set<string>();
      const checks: QualityCheckViewModel[] = data.checks.map((item, index) => {
        const passed =
          typeof item.passed === 'boolean'
            ? item.passed
            : item.result.exitCode === 0 && item.result.exitObserved !== false;
        const checkStatus = passed ? 'passed' : 'failed';
        return {
          name: item.name,
          passed,
          status: item.result.status,
          statusTone: getStatusTone(checkStatus),
          statusLabel: getStatusLabel(checkStatus),
          exitCode: item.result.exitCode,
          exitObserved: item.result.exitObserved,
          outputComplete: item.result.outputComplete,
          error: nonEmptyString(item.result.error),
          commandId: resolveQualityCommandId(
            item,
            index,
            attempt.commands,
            usedCommandIds,
          ),
        };
      });
      const overallStatus =
        data.passed === true
          ? 'passed'
          : data.passed === false
            ? 'failed'
            : isRunning
              ? 'running'
              : 'unknown';
      return {
        kind: 'quality',
        passed: data.passed,
        statusTone: getStatusTone(overallStatus),
        statusLabel: getStatusLabel(overallStatus),
        evidence: nonEmptyString(data.evidence),
        simulated: data.simulated === true,
        checks,
      };
    }
  }

  if (stage.key === 'implementation-commit') {
    const parsedCommit = implementationCommitResultSchema.safeParse(
      attempt.result,
    );
    if (parsedCommit.success) {
      const data = parsedCommit.data;
      const commitSha =
        data.status === 'committed'
          ? nonEmptyString(data.commit)
          : nonEmptyString(data.head);
      return {
        kind: 'implementation-commit',
        status: data.status,
        statusLabel: data.status === 'committed' ? '已提交' : '无改动',
        commitSha,
        shortCommitSha: commitSha ? shortSha(commitSha) : null,
        files: data.files,
      };
    }
  }

  if (stage.key === 'review-base') {
    const parsedBase = reviewBaseResultSchema.safeParse(attempt.result);
    if (parsedBase.success) {
      return {
        kind: 'review-base',
        sha: parsedBase.data.sha,
        shortSha: shortSha(parsedBase.data.sha),
      };
    }
  }

  if (stage.key === 'acceptance') {
    const parsedAcceptance = acceptanceStageResultSchema.safeParse(
      attempt.result,
    );
    if (parsedAcceptance.success) {
      const acc = parsedAcceptance.data.acceptance;
      return {
        kind: 'acceptance',
        acceptance: acc,
        statusTone: getStatusTone(acc),
        statusLabel: getStatusLabel(acc),
        simulated: parsedAcceptance.data.simulated === true,
      };
    }
  }

  return {
    kind: 'unknown-result',
    isEmpty: false,
    entries: shapeGenericEntries(attempt.result),
  };
}

function shapeRoundGateStages(
  detail: AttemptDetailResponse,
  runDetail: RunDetail | null,
): RoundGateStageViewModel[] {
  if (!runDetail) return [];
  return getRoundGateStages(runDetail, detail.stage.round).map((gate) => ({
    stageId: gate.stageId,
    key: gate.key,
    label: gate.label,
    round: gate.round,
    status: gate.status,
    statusTone: getStatusTone(gate.status),
    statusLabel: getStatusLabel(gate.status),
    targetAttemptId: gate.targetAttemptId,
    attemptCount: gate.attemptCount,
    isCurrentStage: gate.stageId === detail.stage.id,
  }));
}

/** 构造 Tab 1「产出与证据」ViewModel（含同轮门禁关联条）。 */
export function shapeOutputTab({
  detail,
  runDetail,
  reviewReportExpanded,
  retroReportExpanded,
}: {
  readonly detail: AttemptDetailResponse;
  readonly runDetail: RunDetail | null;
  readonly reviewReportExpanded: {
    readonly standards: boolean;
    readonly spec: boolean;
  };
  readonly retroReportExpanded: boolean;
}): OutputTabViewModel {
  const result = shapeOutputResult({
    detail,
    reviewReportExpanded,
    retroReportExpanded,
  });
  const gateStages = shapeRoundGateStages(detail, runDetail);
  return {
    ...result,
    gateStages,
  };
}

function formatComparisonValue(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') return raw.trim().length > 0 ? raw : null;
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  if (typeof raw === 'object') return JSON.stringify(raw);
  return null;
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

/** 构造 Tab 3「模型与提示词」ViewModel；非角色阶段返回 null。 */
export function shapeModelTab({
  detail,
  promptCollapsed,
  promptViewMode,
}: {
  readonly detail: AttemptDetailResponse;
  readonly promptCollapsed: Readonly<Record<PromptCardId, boolean>>;
  readonly promptViewMode: Readonly<Record<PromptCardId, PromptViewMode>>;
}): ModelTabViewModel | null {
  const agentRecord = tryParseAgentRecord(detail.attempt.result);
  if (!agentRecord) return null;

  const actual = asRecord(agentRecord.actual) ?? {};
  const settings = asRecord(agentRecord.settings) ?? {};

  const specs: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly actualRaw: unknown;
    readonly settingsRaw: unknown;
  }> = [
    {
      key: 'model',
      label: '模型 (model)',
      actualRaw: actual.model,
      settingsRaw: settings.model,
    },
    {
      key: 'provider',
      label: '提供方 (provider)',
      actualRaw: actual.modelProvider ?? actual.provider,
      settingsRaw: settings.provider,
    },
    {
      key: 'reasoningEffort',
      label: '推理强度 (reasoningEffort)',
      actualRaw: actual.reasoningEffort ?? actual.reasoning_effort,
      settingsRaw: settings.reasoningEffort,
    },
    {
      key: 'fast',
      label: '快速模式 (fast)',
      actualRaw: actual.fast,
      settingsRaw: settings.fast,
    },
    {
      key: 'subagents',
      label: '子代理 (subagents)',
      actualRaw: actual.subagents,
      settingsRaw: settings.subagents,
    },
    {
      key: 'sandbox',
      label: '沙箱策略 (sandbox)',
      actualRaw: actual.sandbox,
      settingsRaw: undefined,
    },
    {
      key: 'approvalPolicy',
      label: '审批策略 (approvalPolicy)',
      actualRaw: actual.approvalPolicy,
      settingsRaw: undefined,
    },
    {
      key: 'approvalsReviewer',
      label: '审批审阅器 (approvalsReviewer)',
      actualRaw: actual.approvalsReviewer,
      settingsRaw: undefined,
    },
    {
      key: 'cwd',
      label: '工作目录 (cwd)',
      actualRaw: actual.cwd,
      settingsRaw: undefined,
    },
  ];

  const comparisonRows: ModelSettingComparisonRow[] = specs.map((spec) => {
    const actualValue = formatComparisonValue(spec.actualRaw);
    const settingsValue = formatComparisonValue(spec.settingsRaw);
    const differs =
      actualValue !== null &&
      settingsValue !== null &&
      actualValue !== settingsValue;
    return {
      key: spec.key,
      label: spec.label,
      actualValue,
      actualDisplay: actualValue ?? EXPLICIT_UNKNOWN,
      settingsValue,
      settingsDisplay: settingsValue ?? EXPLICIT_UNKNOWN,
      differs,
    };
  });

  const usageSummary = summarizeUsage(agentRecord.usage);
  const tokenRows = toTokenBreakdownRows(usageSummary);
  const contextWindow = extractContextWindowStats(agentRecord.usage);

  const prompts: PromptCardViewModel[] = (
    [
      {
        id: 'input' as const,
        title: '实际输入 (input)',
        content: agentRecord.input,
      },
      {
        id: 'instructions' as const,
        title: '角色指令 (instructions)',
        content: agentRecord.instructions,
      },
    ] as const
  ).map((entry) => ({
    id: entry.id,
    title: entry.title,
    content: entry.content,
    charCount: entry.content.length,
    lineCount: countLines(entry.content),
    collapsed: promptCollapsed[entry.id],
    viewMode: promptViewMode[entry.id],
  }));

  return {
    runtimeMeta: {
      executable: nonEmptyString(agentRecord.executable),
      version: nonEmptyString(agentRecord.version),
      threadId: nonEmptyString(agentRecord.threadId),
      simulated: Boolean(agentRecord.simulated || actual.simulated),
    },
    comparisonRows,
    tokenRows,
    cacheHitPct: usageSummary?.cacheHitPct ?? null,
    simulated: Boolean(
      agentRecord.simulated || usageSummary?.simulated || actual.simulated,
    ),
    contextWindow,
    lastTokensLabel: formatTokens(contextWindow.lastTokens),
    contextWindowLabel: formatTokens(contextWindow.contextWindow),
    prompts,
  };
}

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
    rawJson: formatJsonText(item),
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

/** 构造命令日志选择器选项列表（含退出码、耗时与探针标记）。 */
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
    const durationMs = computeElapsedMs(cmd.startedAt, cmd.endedAt);
    return {
      id: cmd.id,
      label: shortCommandLabel(cmd),
      name: cmd.name,
      commandLine: [cmd.command, ...args].join(' ').trim(),
      exitCode,
      durationMs,
      durationLabel: formatDurationMs(durationMs),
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
    attemptStatus === 'failed' ||
    attemptStatus === 'rejected' ||
    attemptStatus === 'interrupted' ||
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
