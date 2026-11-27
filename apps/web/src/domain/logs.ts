import type { CommandDetail, CommandId, LogStream } from '../api/schemas';
import { asRecord, nonEmptyString } from './format';

/** 单次日志分块默认字节数（64 KiB）。 */
export const LOG_CHUNK_BYTES = 64 * 1024;

/** 单次「加载至末尾」批量读取上限（2 MiB）。 */
export const LOG_BATCH_MAX_BYTES = 2 * 1024 * 1024;

/** 判断命令是否为 --version 环境探针命令。 */
export function isProbeCommand(cmd: Pick<CommandDetail, 'args'>): boolean {
  if (!Array.isArray(cmd.args)) return false;
  return cmd.args.some((arg) => arg === '--version');
}

/** 命令执行状态（遵循 ADR-0005：退出观测缺失或为 false 时保持未知）。 */
export type CommandExecutionStatus =
  'running' | 'completed' | 'failed' | 'unknown';

/**
 * 统一推导命令执行状态（ADR-0005）：
 * - endedAt === null && result === null -> running
 * - result === null 或 exitObserved !== true（含 false 与旧记录缺失）-> unknown
 * - exitObserved === true 时按 exitCode !== 0 || signal !== null 判定 failed vs completed
 */
export function deriveCommandExecutionStatus(
  cmd: Pick<CommandDetail, 'endedAt' | 'result'>,
): CommandExecutionStatus {
  if (cmd.endedAt === null && cmd.result === null) {
    return 'running';
  }

  const res = asRecord(cmd.result);
  if (res === null || res.exitObserved !== true) {
    return 'unknown';
  }

  const signal = nonEmptyString(res.signal);
  const exitCode =
    typeof res.exitCode === 'number' && Number.isFinite(res.exitCode)
      ? res.exitCode
      : null;

  if (signal !== null) {
    return 'failed';
  }

  if (exitCode !== null) {
    return exitCode !== 0 ? 'failed' : 'completed';
  }

  return 'unknown';
}

/** 判定命令是否失败：仅当状态为 failed（exitObserved === true 且非零退出/信号终止）时返回 true。 */
export function isCommandFailed(
  cmd: Pick<CommandDetail, 'endedAt' | 'result'>,
): boolean {
  return deriveCommandExecutionStatus(cmd) === 'failed';
}

/**
 * 智能选择默认展示的命令日志：
 * 1) 跳过 --version 探针命令，优先选中首个失败的非探针命令
 * 2) 若无失败，选中首个非探针命令
 * 3) 若全部为探针命令，退化为首个失败命令或第一条命令
 */
export function selectDefaultLogCommandId(
  commands: readonly Pick<
    CommandDetail,
    'id' | 'args' | 'endedAt' | 'result'
  >[],
): CommandId | null {
  if (commands.length === 0) return null;
  const nonProbes = commands.filter((cmd) => !isProbeCommand(cmd));
  if (nonProbes.length > 0) {
    const failedNonProbe = nonProbes.find((cmd) => isCommandFailed(cmd));
    return failedNonProbe?.id ?? nonProbes[0]?.id ?? null;
  }
  const failedProbe = commands.find((cmd) => isCommandFailed(cmd));
  return failedProbe?.id ?? commands[0]?.id ?? null;
}

/** 失败命令当前停留在 stdout 时，提示用户可切换查看 stderr。 */
export function shouldSuggestStderr(
  cmd: Pick<CommandDetail, 'endedAt' | 'result'> | null | undefined,
  stream: LogStream,
): boolean {
  if (!cmd || stream !== 'stdout') return false;
  return isCommandFailed(cmd);
}

export interface LogChunkProgress {
  readonly offset: number;
  readonly loadedBytes: number;
  readonly eof: boolean;
  readonly batchBytesLoaded: number;
  readonly batchLimitReached: boolean;
}

/** 创建初始命令日志分块读取状态。 */
export function createInitialLogProgress(): LogChunkProgress {
  return {
    offset: 0,
    loadedBytes: 0,
    eof: false,
    batchBytesLoaded: 0,
    batchLimitReached: false,
  };
}

export interface NextBatchChunkLimitParams {
  readonly batchBytesLoaded: number;
  readonly maxBatchBytes?: number;
  readonly chunkBytes?: number;
}

/** 计算单次批量续读允许的最大分块字节数，确保不越过 2 MiB 上限。 */
export function nextBatchChunkLimit({
  batchBytesLoaded,
  maxBatchBytes = LOG_BATCH_MAX_BYTES,
  chunkBytes = LOG_CHUNK_BYTES,
}: NextBatchChunkLimitParams): number {
  const remaining = maxBatchBytes - batchBytesLoaded;
  if (remaining <= 0) return 0;
  return Math.min(chunkBytes, remaining);
}

export interface NextLogBatchStateParams {
  readonly state: LogChunkProgress;
  readonly chunk: { readonly bytesRead: number; readonly nextOffset: number };
  readonly requestedLimit?: number;
  readonly maxBatchBytes?: number;
}

/** 根据返回的日志分块推进偏移、累计字节、EOF 与 2 MiB 上限守卫状态。 */
export function nextLogBatchState({
  state,
  chunk,
  requestedLimit = LOG_CHUNK_BYTES,
  maxBatchBytes = LOG_BATCH_MAX_BYTES,
}: NextLogBatchStateParams): LogChunkProgress {
  const bytesRead = Math.max(0, chunk.bytesRead);
  const nextBatchBytes = state.batchBytesLoaded + bytesRead;
  const eof = bytesRead === 0 || bytesRead < requestedLimit;
  const batchLimitReached = !eof && nextBatchBytes >= maxBatchBytes;

  return {
    offset: chunk.nextOffset,
    loadedBytes: state.loadedBytes + bytesRead,
    eof,
    batchBytesLoaded: nextBatchBytes,
    batchLimitReached,
  };
}

/** 根据 Follow tail 增量分块推进偏移、累计字节与 EOF，不计入 2 MiB 手动批量上限守卫。 */
export function nextLogTailState(
  state: LogChunkProgress,
  chunk: { readonly bytesRead: number; readonly nextOffset: number },
  requestedLimit = LOG_CHUNK_BYTES,
): LogChunkProgress {
  const bytesRead = Math.max(0, chunk.bytesRead);
  const eof = bytesRead === 0 || bytesRead < requestedLimit;

  return {
    offset: chunk.nextOffset,
    loadedBytes: state.loadedBytes + bytesRead,
    eof,
    batchBytesLoaded: state.batchBytesLoaded,
    batchLimitReached: state.batchLimitReached,
  };
}

/** 判断批量加载循环是否可以继续拉取下一块。 */
export function canContinueBatchLoad(
  state: Pick<
    LogChunkProgress,
    'eof' | 'batchBytesLoaded' | 'batchLimitReached'
  >,
  maxBatchBytes = LOG_BATCH_MAX_BYTES,
): boolean {
  return (
    !state.eof &&
    !state.batchLimitReached &&
    state.batchBytesLoaded < maxBatchBytes
  );
}

/** 用户确认突破 2 MiB 上限继续读取后，重置当前批次字节计数。 */
export function resetLogBatchCounter(
  state: LogChunkProgress,
): LogChunkProgress {
  return {
    ...state,
    batchBytesLoaded: 0,
    batchLimitReached: false,
  };
}
