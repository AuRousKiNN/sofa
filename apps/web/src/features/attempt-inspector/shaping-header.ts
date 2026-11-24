import { reviewBaseResultSchema } from '../../api';
import type {
  AgentRecord,
  AttemptDetail,
  AttemptDetailResponse,
  AttemptId,
  RunDetail,
} from '../../api';
import {
  asRecord,
  compareAttempts,
  computeElapsedMs,
  deriveAttemptDomainStatus,
  extractAgentExecutionMeta,
  extractContextWindowStats,
  formatDurationMs,
  formatTokens,
  getStageLabel,
  getStageMeta,
  getStatusLabel,
  getStatusPresentation,
  getStatusTone,
  isRoleStage,
  modelIconPath,
  nonEmptyString,
  shortId,
  shortSha,
  summarizeUsage,
} from '../../domain';
import type {
  InspectorHeaderViewModel,
  InspectorRoleHeaderMeta,
  PinnedErrorBannerViewModel,
  SiblingAttemptPill,
} from './contracts';
import { resolveAgentRecord } from './shaping-agent';

function extractStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string');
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

  const attemptsById = new Map<AttemptId, AttemptDetail>();
  for (const stage of matchingStages) {
    for (const attempt of stage.attempts) {
      attemptsById.set(attempt.id, attempt);
    }
  }
  attemptsById.set(detail.attempt.id, detail.attempt);

  const sorted = [...attemptsById.values()].sort(compareAttempts);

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
  agentRecord: AgentRecord | null,
): InspectorRoleHeaderMeta | null {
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
  agentRecord,
  nowMs,
}: {
  readonly detail: AttemptDetailResponse;
  readonly runDetail: RunDetail | null;
  readonly agentRecord?: AgentRecord | null;
  readonly nowMs?: number;
}): InspectorHeaderViewModel {
  const resolvedAgentRecord = resolveAgentRecord(detail, agentRecord);
  const stageMeta = getStageMeta(detail.stage.key);
  const status = deriveAttemptDomainStatus(detail.stage.key, detail.attempt);
  const presentation = getStatusPresentation(status);
  const elapsedMs = computeElapsedMs({
    startedAt: detail.attempt.startedAt,
    endedAt: detail.attempt.endedAt,
    nowMs: status === 'running' ? (nowMs ?? Date.now()) : undefined,
  });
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
    roleMeta: shapeRoleHeaderMeta(detail, resolvedAgentRecord),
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
