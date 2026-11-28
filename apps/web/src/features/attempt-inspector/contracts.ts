import type {
  ApiErrorKind,
  AttemptDetailResponse,
  AttemptId,
  CommandId,
  ExecutionId,
  IssueReference,
  LogStream,
  RunDetail,
  RunId,
  StageId,
} from '../../api';
import type {
  AgentExecutionMeta,
  CommandExecutionStatus,
  ContextWindowStats,
  DomainStatus,
  EventFilterCounts,
  EventFilterKind,
  JsonLine,
  JsonTopLevelEntry,
  MergedEventItem,
  SemanticTone,
  StageKind,
  StatusCategory,
  TokenBreakdownRow,
} from '../../domain';

/** 检验器五个水平粘性 Tab 标识（本地状态，不写入 URL）。 */
export type InspectorTabId = 'output' | 'events' | 'model' | 'logs' | 'json';

export interface InspectorTabDescriptor {
  readonly id: InspectorTabId;
  readonly label: string;
  readonly count: number | null;
  readonly hasFailure: boolean;
  readonly disabled: boolean;
  readonly active: boolean;
}

export interface SiblingAttemptPill {
  readonly attemptId: AttemptId;
  readonly attemptNumber: number;
  readonly executionId: ExecutionId;
  readonly executionAttempt: number | null;
  readonly status: DomainStatus;
  readonly statusTone: SemanticTone;
  readonly statusLabel: string;
  readonly active: boolean;
  readonly label: string;
}

export interface InspectorRoleHeaderMeta {
  readonly agentMeta: AgentExecutionMeta;
  readonly modelIcon: string | null;
  readonly totalTokens: number | null;
  readonly totalTokensLabel: string;
  readonly contextWindowStats: ContextWindowStats;
  readonly simulated: boolean;
}

export interface InspectorHeaderViewModel {
  readonly stageId: StageId;
  readonly stageKey: string;
  readonly stageLabel: string;
  readonly stageKind: StageKind;
  readonly round: number;
  readonly executionId: ExecutionId;
  readonly executionShortId: string;
  readonly executionAttempt: number;
  readonly attemptId: AttemptId;
  readonly attemptShortId: string;
  readonly attemptNumber: number;
  readonly status: DomainStatus;
  readonly statusTone: SemanticTone;
  readonly statusLabel: string;
  readonly statusCategory: StatusCategory;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly elapsedMs: number | null;
  readonly elapsedLabel: string;
  readonly reviewBaseSha: string | null;
  readonly reviewBaseShortSha: string | null;
  readonly roleMeta: InspectorRoleHeaderMeta | null;
  readonly siblingAttempts: readonly SiblingAttemptPill[];
}

export interface PinnedErrorBannerViewModel {
  readonly attemptError: string | null;
  readonly cleanupErrors: readonly string[];
  readonly copyText: string;
}

export interface RoundGateStageViewModel {
  readonly stageId: StageId;
  readonly key: 'quality' | 'implementation-commit' | 'reviewer';
  readonly label: string;
  readonly round: number;
  readonly status: DomainStatus;
  readonly statusTone: SemanticTone;
  readonly statusLabel: string;
  readonly targetAttemptId: AttemptId | null;
  readonly attemptCount: number;
  readonly isCurrentStage: boolean;
}

export interface ReviewFindingViewModel {
  readonly finding: string;
  readonly evidence: readonly string[];
  readonly blocking: boolean;
}

export interface ReviewAxisViewModel {
  readonly key: 'standards' | 'spec';
  readonly label: string;
  readonly summary: string;
  readonly report: string;
  readonly findings: readonly ReviewFindingViewModel[];
  readonly blockingCount: number;
  readonly reportExpanded: boolean;
}

export interface BuilderProtectionViolationViewModel {
  readonly path: string;
  readonly changedPaths: readonly string[];
  readonly restored: boolean;
  readonly error: string | null;
}

export interface DecomposerTaskViewModel {
  readonly issue: IssueReference;
  readonly parent: string | null;
  readonly blockedBy: readonly string[];
}

export interface ScoutFindingViewModel {
  readonly finding: string;
  readonly evidence: readonly string[];
}

export interface QualityCheckViewModel {
  readonly name: string;
  readonly passed: boolean | null;
  readonly status: string;
  readonly statusTone: SemanticTone;
  readonly statusLabel: string;
  readonly exitCode: number | null;
  readonly exitObserved: boolean;
  readonly outputComplete: boolean;
  readonly error: string | null;
  readonly commandId: CommandId | null;
}

export interface GenericKeyValueEntry {
  readonly key: string;
  readonly valuePreview: string;
}

export type OutputResultViewModel =
  | {
      readonly kind: 'reviewer';
      readonly approved: boolean;
      readonly statusTone: SemanticTone;
      readonly statusLabel: string;
      readonly summary: string;
      readonly standards: ReviewAxisViewModel;
      readonly spec: ReviewAxisViewModel;
    }
  | {
      readonly kind: 'retro';
      readonly report: string;
      readonly reportExpanded: boolean;
    }
  | {
      readonly kind: 'builder';
      readonly summary: string;
      readonly commitMessage: string;
      readonly scopeExtensions: readonly string[];
      readonly remainingIssues: readonly string[];
      readonly protectionChecked: boolean;
      readonly violations: readonly BuilderProtectionViolationViewModel[];
      readonly hasViolations: boolean;
    }
  | {
      readonly kind: 'planner';
      readonly summary: string;
      readonly issue: IssueReference;
    }
  | {
      readonly kind: 'decomposer';
      readonly summary: string;
      readonly tasks: readonly DecomposerTaskViewModel[];
    }
  | {
      readonly kind: 'scout';
      readonly summary: string;
      readonly findings: readonly ScoutFindingViewModel[];
    }
  | {
      readonly kind: 'quality';
      readonly passed: boolean | null;
      readonly statusTone: SemanticTone;
      readonly statusLabel: string;
      readonly evidence: string | null;
      readonly simulated: boolean;
      readonly checks: readonly QualityCheckViewModel[];
    }
  | {
      readonly kind: 'implementation-commit';
      readonly status: 'committed' | 'unchanged';
      readonly statusLabel: string;
      readonly commitSha: string | null;
      readonly shortCommitSha: string | null;
      readonly files: readonly string[];
    }
  | {
      readonly kind: 'review-base';
      readonly sha: string;
      readonly shortSha: string;
    }
  | {
      readonly kind: 'acceptance';
      readonly acceptance: 'passed' | 'failed';
      readonly statusTone: SemanticTone;
      readonly statusLabel: string;
      readonly simulated: boolean;
    }
  | {
      readonly kind: 'running-empty';
      readonly canNavigateToEvents: boolean;
      readonly canNavigateToLogs: boolean;
    }
  | {
      readonly kind: 'unknown-result';
      readonly isEmpty: boolean;
      readonly entries: readonly GenericKeyValueEntry[];
    };

export type OutputTabViewModel = OutputResultViewModel & {
  readonly gateStages: readonly RoundGateStageViewModel[];
};

export interface EventItemViewModel extends MergedEventItem {
  readonly statusTone: SemanticTone;
  readonly badgeText: string;
  readonly previewText: string;
  readonly durationLabel: string;
  readonly observedTimeLabel: string;
  readonly expanded: boolean;
  readonly formattedArguments: string;
  readonly rawJson: string;
}

export interface EventsTabViewModel {
  readonly items: readonly EventItemViewModel[];
  readonly totalMergedCount: number;
  readonly counts: EventFilterCounts;
  readonly filter: EventFilterKind;
  readonly q: string;
  readonly firstFailedId: number | null;
  readonly firstFailedRowKey: string | null;
  readonly highlightedRowKey: string | null;
  readonly expandedKeys: ReadonlySet<string>;
}

export interface ModelSettingComparisonRow {
  readonly key: string;
  readonly label: string;
  readonly actualValue: string | null;
  readonly actualDisplay: string;
  readonly settingsValue: string | null;
  readonly settingsDisplay: string;
  readonly differs: boolean;
}

export type PromptCardId = 'input' | 'instructions';
export type PromptViewMode = 'text' | 'markdown';

export interface PromptCardViewModel {
  readonly id: PromptCardId;
  readonly title: string;
  readonly content: string;
  readonly charCount: number;
  readonly lineCount: number;
  readonly collapsed: boolean;
  readonly viewMode: PromptViewMode;
}

export interface ModelRuntimeMeta {
  readonly executable: string | null;
  readonly version: string | null;
  readonly threadId: string | null;
  readonly simulated: boolean;
}

export interface ModelTabViewModel {
  readonly runtimeMeta: ModelRuntimeMeta;
  readonly comparisonRows: readonly ModelSettingComparisonRow[];
  readonly tokenRows: readonly TokenBreakdownRow[];
  readonly cacheHitPct: number | null;
  readonly simulated: boolean;
  readonly contextWindow: ContextWindowStats;
  readonly lastTokensLabel: string;
  readonly contextWindowLabel: string;
  readonly prompts: readonly PromptCardViewModel[];
}

export type { CommandExecutionStatus };

export interface LogCommandOptionViewModel {
  readonly id: CommandId;
  readonly label: string;
  readonly name: string;
  readonly commandLine: string;
  readonly exitCode: number | null;
  readonly durationMs: number | null;
  readonly durationLabel: string;
  readonly status: CommandExecutionStatus;
  readonly statusTone: SemanticTone;
  readonly statusLabel: string;
  readonly failed: boolean;
  readonly isProbe: boolean;
}

export interface CommandLogsTabViewModel {
  readonly commands: readonly LogCommandOptionViewModel[];
  readonly selectedCommandId: CommandId | null;
  readonly stream: LogStream;
  readonly suggestStderr: boolean;
  readonly text: string;
  readonly offset: number;
  readonly bytesRead: number;
  readonly eof: boolean;
  readonly chunkSize: number;
  readonly batchLoadedBytes: number;
  readonly batchMaxBytes: number;
  readonly hitBatchLimit: boolean;
  readonly followTail: boolean;
  readonly canFollowTail: boolean;
  readonly showLineNumbers: boolean;
  readonly wrapLines: boolean;
  readonly loading: boolean;
  readonly error: string | null;
}

export interface RawJsonTabViewModel {
  readonly formatted: string;
  readonly lines: readonly JsonLine[];
  readonly topLevelEntries: readonly JsonTopLevelEntry[];
  readonly collapsedKeys: ReadonlySet<string>;
}

export type AttemptInspectorViewModel =
  | {
      readonly state: 'loading';
      readonly attemptId: AttemptId | null;
      readonly matrixCollapsed: boolean;
    }
  | {
      readonly state: 'not-found';
      readonly attemptId: AttemptId | null;
      readonly matrixCollapsed: boolean;
      readonly message: string;
      readonly canResetToDefault: boolean;
    }
  | {
      readonly state: 'error';
      readonly attemptId: AttemptId | null;
      readonly matrixCollapsed: boolean;
      readonly errorCode: string;
      readonly errorKind: ApiErrorKind | 'unknown';
      readonly message: string;
    }
  | {
      readonly state: 'ready';
      readonly attemptId: AttemptId;
      readonly matrixCollapsed: boolean;
      readonly refreshing: boolean;
      readonly header: InspectorHeaderViewModel;
      readonly errorBanner: PinnedErrorBannerViewModel | null;
      readonly tabs: readonly InspectorTabDescriptor[];
      readonly activeTab: InspectorTabId;
      readonly output: OutputTabViewModel;
      readonly events: EventsTabViewModel;
      readonly model: ModelTabViewModel | null;
      readonly logs: CommandLogsTabViewModel;
      readonly json: RawJsonTabViewModel;
    };

export interface AttemptInspectorCallbacks {
  readonly onToggleMatrixCollapsed: () => void;
  readonly onResetToDefaultAttempt: () => void;
  readonly onRetry: () => void;
  readonly onSelectAttempt: (attemptId: AttemptId) => void;
  readonly onSelectTab: (tab: InspectorTabId) => void;
  readonly output: {
    readonly onToggleReviewReport: (axis: 'standards' | 'spec') => void;
    readonly onToggleRetroReport: () => void;
    readonly onJumpToCommandLog: (commandId: CommandId) => void;
    readonly onSelectGateAttempt: (attemptId: AttemptId) => void;
  };
  readonly events: {
    readonly onChangeFilter: (filter: EventFilterKind) => void;
    readonly onChangeQuery: (q: string) => void;
    readonly onToggleExpanded: (rowKey: string) => void;
    readonly onJumpToFirstFailed: () => void;
    readonly onResetFilters: () => void;
  };
  readonly model: {
    readonly onTogglePromptCollapsed: (id: PromptCardId) => void;
    readonly onChangePromptViewMode: (
      id: PromptCardId,
      mode: PromptViewMode,
    ) => void;
  };
  readonly logs: {
    readonly onSelectCommand: (commandId: CommandId) => void;
    readonly onSelectStream: (stream: LogStream) => void;
    readonly onLoadNextChunk: () => void;
    readonly onLoadToEnd: () => void;
    readonly onContinuePastLimit: () => void;
    readonly onToggleFollowTail: () => void;
    readonly onReload: () => void;
    readonly onToggleLineNumbers: () => void;
    readonly onToggleWrapLines: () => void;
  };
  readonly json: {
    readonly onToggleCollapseKey: (key: string) => void;
    readonly onExpandAll: () => void;
    readonly onCollapseAll: () => void;
  };
}

export interface AttemptInspectorProps {
  readonly viewModel: AttemptInspectorViewModel;
  readonly callbacks: AttemptInspectorCallbacks;
}

export interface UseAttemptInspectorOptions {
  readonly runId: RunId;
  readonly attemptId: AttemptId | null;
  readonly runDetail: RunDetail | null;
  readonly matrixCollapsed: boolean;
  readonly onSelectAttempt: (attemptId: AttemptId) => void;
  readonly onToggleMatrixCollapsed: () => void;
  readonly onResetToDefaultAttempt: () => void;
}

export type AttemptDataLookupState =
  | {
      readonly status: 'idle' | 'loading';
    }
  | {
      readonly status: 'not-found';
      readonly message: string;
    }
  | {
      readonly status: 'error';
      readonly code: string;
      readonly kind: ApiErrorKind | 'unknown';
      readonly message: string;
    }
  | {
      readonly status: 'ready';
      readonly detail: AttemptDetailResponse;
      readonly events: readonly import('../../api').EventRow[];
      readonly eventsDrained: boolean;
      readonly refreshing: boolean;
    };
