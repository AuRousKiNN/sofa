import type {
  AcceptanceStatus,
  ProjectKind,
  RunId,
  RunStatus,
  StageProgress,
} from '../../api';
import type {
  DomainStatus,
  PaginationMeta,
  StatusPresentation,
} from '../../domain';
import type { PageSize } from '../../router';

export type RunIndexDiagnosticState =
  | { readonly kind: 'ready' }
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'invalid-query';
      readonly issues: readonly string[];
      readonly resetHref: string;
    }
  | { readonly kind: 'history-unavailable'; readonly message: string }
  | {
      readonly kind: 'error';
      readonly code: string;
      readonly message: string;
      readonly isBadRequest: boolean;
      readonly resetHref: string;
    }
  | { readonly kind: 'empty-db' }
  | { readonly kind: 'empty-scope'; readonly clearScopeHref: string }
  | {
      readonly kind: 'empty-page';
      readonly page: number;
      readonly totalPages: number;
      readonly total: number;
      readonly resetPageHref: string;
    }
  | { readonly kind: 'empty-filter' };

export interface RunIndexRowViewModel {
  readonly id: RunId;
  readonly shortId: string;
  readonly href: string;
  readonly workflow: string;
  readonly status: DomainStatus;
  readonly statusPresentation: StatusPresentation;
  readonly acceptance: DomainStatus;
  readonly acceptancePresentation: StatusPresentation;
  readonly requestSummary: string | null;
  readonly displayTitle: string;
  readonly error: string | null;
  readonly project: string | null;
  readonly projectKind: ProjectKind;
  readonly projectLabel: string;
  readonly checkout: string;
  readonly checkoutDisplay: string;
  readonly stageProgress: StageProgress;
  readonly stageProgressPct: number;
  readonly elapsedMs: number;
  readonly elapsedLabel: string;
  readonly startedAt: string;
  readonly startedAtLabel: string;
  readonly totalTokens: number | null;
  readonly totalTokensLabel: string;
  readonly simulatedUsage: boolean;
}

export interface RunIndexFilterOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface RunIndexPaginationViewModel extends PaginationMeta<PageSize> {
  readonly pageSizeOptions: readonly PageSize[];
}

export interface RunIndexFiltersViewModel {
  readonly status: RunStatus | null;
  readonly acceptance: AcceptanceStatus | null;
  readonly workflow: string | null;
  readonly q: string;
  readonly statusOptions: readonly RunIndexFilterOption<RunStatus>[];
  readonly acceptanceOptions: readonly RunIndexFilterOption<AcceptanceStatus>[];
  readonly workflowOptions: readonly string[];
}

export interface RunIndexScopeViewModel {
  readonly matchedCount: number;
  readonly pageCount: number;
  readonly totalCount: number;
  readonly hasActiveClientFilters: boolean;
  readonly hasActiveServerScope: boolean;
  readonly summaryText: string;
}

export interface RunIndexViewModel {
  readonly diagnostic: RunIndexDiagnosticState;
  readonly refreshing: boolean;
  readonly rows: readonly RunIndexRowViewModel[];
  readonly pagination: RunIndexPaginationViewModel;
  readonly filters: RunIndexFiltersViewModel;
  readonly scope: RunIndexScopeViewModel;
}

export interface RunIndexCallbacks {
  readonly onPageChange: (page: number) => void;
  readonly onPageSizeChange: (pageSize: PageSize) => void;
  readonly onSwitchToPageSize100: () => void;
  readonly onStatusFilterChange: (status: RunStatus | null) => void;
  readonly onAcceptanceFilterChange: (
    acceptance: AcceptanceStatus | null,
  ) => void;
  readonly onWorkflowFilterChange: (workflow: string | null) => void;
  readonly onSearchQueryChange: (q: string) => void;
  readonly onResetFilters: () => void;
  readonly onClearScope: () => void;
  readonly onResetToFirstPage: () => void;
  readonly onResetInvalidQuery: () => void;
  readonly onRefresh: () => void;
}

export interface RunIndexProps {
  readonly viewModel: RunIndexViewModel;
  readonly callbacks: RunIndexCallbacks;
  readonly onNavigate?: ((href: string) => void) | undefined;
}
