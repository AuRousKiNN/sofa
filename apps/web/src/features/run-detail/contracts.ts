import type { ReactNode } from 'react';
import type {
  AttemptDetail,
  AttemptId,
  ProjectKind,
  RunDetail,
  RunId,
  StageDetail,
  StageId,
} from '../../api';
import type {
  DomainStatus,
  MatrixAttemptEntry,
  PaginationMeta,
  RoundGateStageSummary,
  StageMeta,
  StatusPresentation,
  UsageSummary,
} from '../../domain';
import type { PageSize } from '../../router';

export type RunDetailDiagnosticState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready' }
  | {
      readonly kind: 'not-found';
      readonly runId: RunId;
      readonly message: string;
    }
  | { readonly kind: 'history-unavailable'; readonly message: string }
  | {
      readonly kind: 'error';
      readonly code: string;
      readonly message: string;
    };

export interface RunHeaderViewModel {
  readonly runId: RunId;
  readonly shortId: string;
  readonly workflow: string;
  readonly status: DomainStatus;
  readonly statusPresentation: StatusPresentation;
  readonly acceptance: DomainStatus;
  readonly acceptancePresentation: StatusPresentation;
  readonly observation: string | null;
  readonly requestSummary: string | null;
  readonly displayTitle: string;
  readonly specification: string | null;
  readonly project: string | null;
  readonly projectKind: ProjectKind;
  readonly projectLabel: string;
  readonly checkout: string;
  readonly checkoutDisplay: string;
  readonly startedAt: string;
  readonly startedAtLabel: string;
  readonly endedAt: string | null;
  readonly endedAtLabel: string;
  readonly elapsedMs: number | null;
  readonly elapsedLabel: string;
  readonly error: string | null;
  readonly usageSummary: UsageSummary | null;
  readonly totalTokensLabel: string;
  readonly executionCount: number;
  readonly stageCount: number;
}

export interface StageMatrixCellViewModel {
  readonly stageId: StageId;
  readonly stageKey: string;
  readonly stageLabel: string;
  readonly round: number;
  readonly status: DomainStatus;
  readonly statusPresentation: StatusPresentation;
  readonly attemptCount: number;
  readonly latestAttemptId: AttemptId | null;
  readonly targetAttemptId: AttemptId | null;
  readonly selected: boolean;
  readonly href: string | null;
  readonly attempts: readonly MatrixAttemptEntry[];
}

export interface StageMatrixRowViewModel {
  readonly round: number;
  readonly roundLabel: string;
  readonly cells: Readonly<Record<string, StageMatrixCellViewModel>>;
}

export interface StageMatrixViewModel {
  readonly columns: readonly StageMeta[];
  readonly rows: readonly StageMatrixRowViewModel[];
  readonly collapsed: boolean;
  readonly defaultAttemptId: AttemptId | null;
  readonly selectedAttemptId: AttemptId | null;
}

export interface RunSidebarItemViewModel {
  readonly runId: RunId;
  readonly shortId: string;
  readonly pinned: boolean;
  readonly pinnedLabel: string | null;
  readonly active: boolean;
  readonly href: string;
  readonly status: DomainStatus;
  readonly statusPresentation: StatusPresentation;
  readonly workflow: string;
  readonly projectLabel: string;
  readonly elapsedLabel: string;
  readonly title: string;
  readonly showShortId: boolean;
  readonly stageProgressText: string;
  readonly acceptance: DomainStatus;
  readonly acceptancePresentation: StatusPresentation;
}

export type RunSidebarPaginationViewModel = PaginationMeta<PageSize>;

export interface RunSidebarViewModel {
  readonly open: boolean;
  readonly q: string;
  readonly loading: boolean;
  readonly error: string | null;
  readonly invalidQueryIssues: readonly string[];
  readonly backToIndexHref: string;
  readonly items: readonly RunSidebarItemViewModel[];
  readonly pagination: RunSidebarPaginationViewModel;
}

export interface RunDetailViewModel {
  readonly diagnostic: RunDetailDiagnosticState;
  readonly refreshing: boolean;
  readonly runId: RunId;
  readonly selectedAttemptId: AttemptId | null;
  readonly defaultAttemptId: AttemptId | null;
  readonly detail: RunDetail | null;
  readonly selectedStage: StageDetail | null;
  readonly selectedAttempt: AttemptDetail | null;
  readonly sameRoundGates: readonly RoundGateStageSummary[];
  readonly stageAttempts: readonly MatrixAttemptEntry[];
  readonly header: RunHeaderViewModel | null;
  readonly matrix: StageMatrixViewModel | null;
  readonly sidebar: RunSidebarViewModel;
}

export interface RunDetailCallbacks {
  readonly onSelectAttempt: (attemptId: AttemptId) => void;
  readonly onSelectDefaultAttempt: () => void;
  readonly onToggleMatrixCollapsed: () => void;
  readonly onToggleSidebar: () => void;
  readonly onCloseSidebar: () => void;
  readonly onSidebarSearchChange: (q: string) => void;
  readonly onSidebarPageChange: (page: number) => void;
  readonly onRefresh: () => void;
}

export interface RunDetailProps {
  readonly viewModel: RunDetailViewModel;
  readonly callbacks: RunDetailCallbacks;
  readonly onNavigate?: ((href: string) => void) | undefined;
  readonly inspectorSlot?: ReactNode;
}
