import type { AgentRecord, AttemptDetailResponse } from '../../api';
import {
  EXPLICIT_UNKNOWN,
  asRecord,
  extractContextWindowStats,
  formatTokens,
  nonEmptyString,
  summarizeUsage,
  toTokenBreakdownRows,
} from '../../domain';
import type {
  ModelSettingComparisonRow,
  ModelTabViewModel,
  PromptCardId,
  PromptCardViewModel,
  PromptViewMode,
} from './contracts';
import { resolveAgentRecord } from './shaping-agent';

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
  agentRecord,
  promptCollapsed,
  promptViewMode,
}: {
  readonly detail: AttemptDetailResponse;
  readonly agentRecord?: AgentRecord | null;
  readonly promptCollapsed: Readonly<Record<PromptCardId, boolean>>;
  readonly promptViewMode: Readonly<Record<PromptCardId, PromptViewMode>>;
}): ModelTabViewModel | null {
  const resolvedAgentRecord = resolveAgentRecord(detail, agentRecord);
  if (!resolvedAgentRecord) return null;

  const actual = asRecord(resolvedAgentRecord.actual) ?? {};
  const settings = asRecord(resolvedAgentRecord.settings) ?? {};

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

  const usageSummary = summarizeUsage(resolvedAgentRecord.usage);
  const tokenRows = toTokenBreakdownRows(usageSummary);
  const contextWindow = extractContextWindowStats(resolvedAgentRecord.usage);

  const prompts: PromptCardViewModel[] = (
    [
      {
        id: 'input' as const,
        title: '实际输入 (input)',
        content: resolvedAgentRecord.input,
      },
      {
        id: 'instructions' as const,
        title: '角色指令 (instructions)',
        content: resolvedAgentRecord.instructions,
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
      executable: nonEmptyString(resolvedAgentRecord.executable),
      version: nonEmptyString(resolvedAgentRecord.version),
      threadId: nonEmptyString(resolvedAgentRecord.threadId),
      simulated: Boolean(resolvedAgentRecord.simulated || actual.simulated),
    },
    comparisonRows,
    tokenRows,
    cacheHitPct: usageSummary?.cacheHitPct ?? null,
    simulated: Boolean(
      resolvedAgentRecord.simulated ||
      usageSummary?.simulated ||
      actual.simulated,
    ),
    contextWindow,
    lastTokensLabel: formatTokens(contextWindow.lastTokens),
    contextWindowLabel: formatTokens(contextWindow.contextWindow),
    prompts,
  };
}
