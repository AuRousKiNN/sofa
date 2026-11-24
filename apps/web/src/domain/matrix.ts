import type { AttemptDetail, RunDetail, StageDetail } from '../api/schemas';
import { asRecord, parseTimestampMs } from './format';
import {
  CANONICAL_STAGE_ORDER,
  getStageMeta,
  normalizeDomainStatus,
} from './status';
import type { DomainStatus, StageMeta } from './status';

export interface MatrixAttemptEntry {
  readonly attemptId: string;
  readonly attemptNumber: number;
  readonly executionId: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly status: DomainStatus;
  readonly attempt: AttemptDetail;
}

export interface MatrixCell {
  readonly stageId: string;
  readonly stageKey: string;
  readonly round: number;
  readonly status: DomainStatus;
  readonly attemptCount: number;
  readonly latestAttemptId: string | null;
  readonly attempts: readonly MatrixAttemptEntry[];
}

export interface MatrixRoundRow {
  readonly round: number;
  readonly cells: Readonly<Record<string, MatrixCell>>;
}

export interface StageMatrix {
  readonly columns: readonly StageMeta[];
  readonly rounds: readonly MatrixRoundRow[];
}

const CANONICAL_INDEX = new Map<string, number>(
  CANONICAL_STAGE_ORDER.map((key, index) => [key, index]),
);

function stageOrderRank(key: string): number {
  return CANONICAL_INDEX.get(key) ?? CANONICAL_STAGE_ORDER.length;
}

/** 结合执行状态与阶段产出判定（reviewer/quality/acceptance）推导语义状态。 */
export function deriveAttemptDomainStatus(
  stageKey: string,
  attempt: AttemptDetail,
): DomainStatus {
  if (attempt.status === 'running') return 'running';
  if (attempt.status === 'interrupted') return 'interrupted';

  const outerResult = asRecord(attempt.result);
  if (stageKey === 'reviewer') {
    const inner = asRecord(outerResult?.result) ?? outerResult;
    if (inner?.approved === false) return 'rejected';
    if (inner?.approved === true) return 'approved';
  }

  if (stageKey === 'quality') {
    if (outerResult?.passed === false) return 'failed';
    if (outerResult?.passed === true) return 'passed';
  }

  if (stageKey === 'acceptance') {
    if (outerResult?.acceptance === 'failed') return 'failed';
    if (outerResult?.acceptance === 'passed') return 'passed';
  }

  return normalizeDomainStatus(attempt.status);
}

function deriveStageStatus(stage: StageDetail): DomainStatus {
  if (stage.attempts.length === 0) {
    return normalizeDomainStatus(stage.status);
  }
  const sorted = sortAttemptsAscending(stage.attempts);
  const latest = sorted[sorted.length - 1];
  return latest ? deriveAttemptDomainStatus(stage.key, latest) : 'unknown';
}

function sortAttemptsAscending(
  attempts: readonly AttemptDetail[],
): AttemptDetail[] {
  return [...attempts].sort((a, b) => {
    if (a.attempt !== b.attempt) return a.attempt - b.attempt;
    const ta = parseTimestampMs(a.startedAt) ?? Number.MAX_SAFE_INTEGER;
    const tb = parseTimestampMs(b.startedAt) ?? Number.MAX_SAFE_INTEGER;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
}

function buildMatrixCell(stage: StageDetail): MatrixCell {
  const sorted = sortAttemptsAscending(stage.attempts);
  const entries: MatrixAttemptEntry[] = sorted.map((attempt) => ({
    attemptId: attempt.id,
    attemptNumber: attempt.attempt,
    executionId: attempt.executionId,
    startedAt: attempt.startedAt,
    endedAt: attempt.endedAt,
    status: deriveAttemptDomainStatus(stage.key, attempt),
    attempt,
  }));
  const latest = entries[entries.length - 1];
  const status = latest ? latest.status : normalizeDomainStatus(stage.status);

  return {
    stageId: stage.id,
    stageKey: stage.key,
    round: stage.round,
    status,
    attemptCount: entries.length,
    latestAttemptId: latest?.attemptId ?? null,
    attempts: entries,
  };
}

function mergeMatrixCells(
  existing: MatrixCell,
  incoming: MatrixCell,
): MatrixCell {
  const combinedAttempts = [...existing.attempts, ...incoming.attempts].sort(
    (a, b) => {
      if (a.attemptNumber !== b.attemptNumber) {
        return a.attemptNumber - b.attemptNumber;
      }
      const ta = parseTimestampMs(a.startedAt) ?? Number.MAX_SAFE_INTEGER;
      const tb = parseTimestampMs(b.startedAt) ?? Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return a.attemptId.localeCompare(b.attemptId);
    },
  );
  const latest = combinedAttempts[combinedAttempts.length - 1];
  return {
    stageId: incoming.stageId,
    stageKey: existing.stageKey,
    round: existing.round,
    status: latest?.status ?? incoming.status,
    attemptCount: combinedAttempts.length,
    latestAttemptId: latest?.attemptId ?? null,
    attempts: combinedAttempts,
  };
}

/** 将 RunDetail 推导为按轮次 × 阶段组织的方案 B 状态矩阵。 */
export function buildStageMatrix(detail: RunDetail): StageMatrix {
  const columnKeys: string[] = [];
  const seenKeys = new Set<string>();
  const roundMap = new Map<number, Map<string, MatrixCell>>();

  for (const stage of detail.stages) {
    if (!seenKeys.has(stage.key)) {
      seenKeys.add(stage.key);
      columnKeys.push(stage.key);
    }

    let cellsForRound = roundMap.get(stage.round);
    if (!cellsForRound) {
      cellsForRound = new Map<string, MatrixCell>();
      roundMap.set(stage.round, cellsForRound);
    }

    const nextCell = buildMatrixCell(stage);
    const existing = cellsForRound.get(stage.key);
    cellsForRound.set(
      stage.key,
      existing ? mergeMatrixCells(existing, nextCell) : nextCell,
    );
  }

  const columns = [...columnKeys]
    .sort((a, b) => {
      const rankDiff = stageOrderRank(a) - stageOrderRank(b);
      if (rankDiff !== 0) return rankDiff;
      return columnKeys.indexOf(a) - columnKeys.indexOf(b);
    })
    .map((key) => getStageMeta(key));

  const rounds: MatrixRoundRow[] = [...roundMap.entries()]
    .sort(([roundA], [roundB]) => roundA - roundB)
    .map(([round, cellMap]) => ({
      round,
      cells: Object.fromEntries(cellMap.entries()),
    }));

  return { columns, rounds };
}

interface FlattenedAttempt {
  readonly stage: StageDetail;
  readonly attempt: AttemptDetail;
  readonly status: DomainStatus;
  readonly startedMs: number;
}

function flattenAttemptsChronologically(detail: RunDetail): FlattenedAttempt[] {
  const list: FlattenedAttempt[] = [];
  for (const stage of detail.stages) {
    for (const attempt of stage.attempts) {
      list.push({
        stage,
        attempt,
        status: deriveAttemptDomainStatus(stage.key, attempt),
        startedMs:
          parseTimestampMs(attempt.startedAt) ?? Number.MAX_SAFE_INTEGER,
      });
    }
  }
  return list.sort((a, b) => {
    if (a.startedMs !== b.startedMs) return a.startedMs - b.startedMs;
    if (a.stage.round !== b.stage.round) return a.stage.round - b.stage.round;
    const rankDiff = stageOrderRank(a.stage.key) - stageOrderRank(b.stage.key);
    if (rankDiff !== 0) return rankDiff;
    if (a.attempt.attempt !== b.attempt.attempt) {
      return a.attempt.attempt - b.attempt.attempt;
    }
    return a.attempt.id.localeCompare(b.attempt.id);
  });
}

/**
 * 按固定优先级计算进入运行详情时的默认聚焦尝试：
 * 1) 首个 running 尝试
 * 2) 最近一次 failed / interrupted / rejected 尝试
 * 3) 时间最新的尝试
 * 4) 无尝试则返回 null
 */
export function selectDefaultAttemptId(detail: RunDetail): string | null {
  const chronological = flattenAttemptsChronologically(detail);
  if (chronological.length === 0) return null;

  const firstRunning = chronological.find(
    (entry) => entry.status === 'running',
  );
  if (firstRunning) return firstRunning.attempt.id;

  for (let i = chronological.length - 1; i >= 0; i -= 1) {
    const entry = chronological[i];
    if (!entry) continue;
    if (
      entry.status === 'failed' ||
      entry.status === 'interrupted' ||
      entry.status === 'rejected'
    ) {
      return entry.attempt.id;
    }
  }

  return chronological[chronological.length - 1]?.attempt.id ?? null;
}

const GATE_STAGE_KEYS = [
  'quality',
  'implementation-commit',
  'reviewer',
] as const;

export interface RoundGateStageSummary {
  readonly stageId: string;
  readonly key: (typeof GATE_STAGE_KEYS)[number];
  readonly label: string;
  readonly round: number;
  readonly status: DomainStatus;
  readonly targetAttemptId: string | null;
  readonly attemptCount: number;
}

/** 提取同一轮次的门禁阶段（质量检查 / 待审提交 / 独立审查）摘要，用于底部关联条。 */
export function getRoundGateStages(
  detail: RunDetail,
  round: number,
): RoundGateStageSummary[] {
  const out: RoundGateStageSummary[] = [];
  for (const gateKey of GATE_STAGE_KEYS) {
    const stage = detail.stages.find(
      (item) => item.round === round && item.key === gateKey,
    );
    if (!stage) continue;
    const sorted = sortAttemptsAscending(stage.attempts);
    const latest = sorted[sorted.length - 1];
    out.push({
      stageId: stage.id,
      key: gateKey,
      label: getStageMeta(gateKey).label,
      round,
      status: deriveStageStatus(stage),
      targetAttemptId: latest?.id ?? null,
      attemptCount: stage.attempts.length,
    });
  }
  return out;
}
