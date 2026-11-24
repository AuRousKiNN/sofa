export {
  CANONICAL_STAGE_ORDER,
  DOMAIN_STATUSES,
  getStageLabel,
  getStageMeta,
  getStatusLabel,
  getStatusPresentation,
  getStatusTone,
  isAttentionStatus,
  isDomainStatus,
  isRoleStage,
  normalizeDomainStatus,
} from './status';
export type {
  DomainStatus,
  KnownStageKey,
  SemanticTone,
  StageKind,
  StageMeta,
  StatusCategory,
  StatusPresentation,
} from './status';

export {
  EXPLICIT_UNKNOWN,
  asRecord,
  compactShellCommand,
  computeElapsedMs,
  explicitUnknown,
  extractAgentExecutionMeta,
  extractContextWindowStats,
  extractRequestSummary,
  formatClockTime,
  formatDurationMs,
  formatTimestamp,
  formatTokens,
  knownNonNegativeNumber,
  modelIconPath,
  nonEmptyString,
  parseTimestampMs,
  shortCommandLabel,
  shortId,
  shortSha,
  summarizeUsage,
  toTokenBreakdownRows,
  truncatePathMiddle,
} from './format';
export type {
  AgentExecutionMeta,
  ContextThreshold,
  ContextWindowStats,
  TimestampFormatOptions,
  TokenBreakdown,
  TokenBreakdownRow,
  UsageSummary,
} from './format';

export {
  buildStageMatrix,
  deriveAttemptDomainStatus,
  getRoundGateStages,
  selectDefaultAttemptId,
} from './matrix';
export type {
  MatrixAttemptEntry,
  MatrixCell,
  MatrixRoundRow,
  RoundGateStageSummary,
  StageMatrix,
} from './matrix';

export {
  extractEventExitCode,
  filterEvents,
  isEventFailed,
  mergeEvents,
} from './events';
export type {
  EventFilterCounts,
  EventFilterKind,
  FilteredEventsResult,
  MergedEventItem,
} from './events';

export {
  LOG_BATCH_MAX_BYTES,
  LOG_CHUNK_BYTES,
  canContinueBatchLoad,
  createInitialLogProgress,
  isCommandFailed,
  isProbeCommand,
  nextBatchChunkLimit,
  nextLogBatchState,
  resetLogBatchCounter,
  selectDefaultLogCommandId,
  shouldSuggestStderr,
} from './logs';
export type { LogChunkProgress } from './logs';

export { extractWorkflowOptions, filterRunsPage } from './filters';
export type { FilteredRunsResult, RunQuickFilter } from './filters';

export {
  extractTopLevelJsonEntries,
  formatJsonText,
  tokenizeJson,
  tokenizeJsonLines,
} from './json-tokens';
export type {
  JsonLine,
  JsonToken,
  JsonTokenKind,
  JsonTopLevelEntry,
} from './json-tokens';
