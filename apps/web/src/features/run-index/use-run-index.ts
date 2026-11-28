import { useCallback, useMemo } from 'react';
import { formatApiErrorMessage, isApiError } from '../../api';
import type { AcceptanceStatus, RunStatus, RunSummary } from '../../api';
import {
  buildPaginationMeta,
  clampPage,
  extractRequestSummary,
  extractWorkflowOptions,
  filterRunsPage,
  formatDurationMs,
  formatTimestamp,
  formatTokens,
  getStatusPresentation,
  nonEmptyString,
  normalizeDomainStatus,
  shortId,
  summarizeUsage,
  truncatePathMiddle,
} from '../../domain';
import { DEFAULT_CLIENT_FILTER, PAGE_SIZES, useRouter } from '../../router';
import type { PageSize } from '../../router';
import { useRunCatalog } from '../../state';
import type {
  RunIndexCallbacks,
  RunIndexDiagnosticState,
  RunIndexFilterOption,
  RunIndexPaginationViewModel,
  RunIndexRowViewModel,
  RunIndexViewModel,
} from './contracts';

const RUN_STATUS_OPTIONS = [
  { value: 'running', label: '运行中' },
  { value: 'completed', label: '已完成' },
  { value: 'interrupted', label: '已中断' },
] as const satisfies readonly RunIndexFilterOption<RunStatus>[];

const ACCEPTANCE_OPTIONS = [
  { value: 'passed', label: '已通过' },
  { value: 'failed', label: '未通过' },
  { value: 'unknown', label: '未知' },
] as const satisfies readonly RunIndexFilterOption<AcceptanceStatus>[];

function toRowViewModel(run: RunSummary, href: string): RunIndexRowViewModel {
  const requestSummary = extractRequestSummary(run.request, run.specification);
  const short = shortId(run.id);
  const usageSummary = summarizeUsage(run.usage);
  const stageProgressPct =
    run.stageProgress.total > 0
      ? Math.min(
          100,
          Math.round(
            (run.stageProgress.completed / run.stageProgress.total) * 100,
          ),
        )
      : 0;

  return {
    id: run.id,
    shortId: short,
    href,
    workflow: run.workflow,
    status: normalizeDomainStatus(run.status),
    statusPresentation: getStatusPresentation(run.status, 'execution'),
    acceptance: normalizeDomainStatus(run.acceptance),
    acceptancePresentation: getStatusPresentation(run.acceptance, 'judgment'),
    requestSummary,
    displayTitle: requestSummary ?? short,
    error: nonEmptyString(run.error),
    project: run.project,
    projectKind: run.project !== null ? 'explicit' : 'checkout',
    projectLabel: run.project ?? truncatePathMiddle(run.checkout),
    checkout: run.checkout,
    checkoutDisplay: truncatePathMiddle(run.checkout),
    stageProgress: run.stageProgress,
    stageProgressPct,
    elapsedMs: run.elapsedMs,
    elapsedLabel: formatDurationMs(run.elapsedMs),
    startedAt: run.startedAt,
    startedAtLabel: formatTimestamp(run.startedAt),
    totalTokens: usageSummary?.tokens.total ?? null,
    totalTokensLabel: formatTokens(usageSummary?.tokens.total),
    simulatedUsage: usageSummary?.simulated ?? false,
  };
}

export interface UseRunIndexResult {
  readonly viewModel: RunIndexViewModel;
  readonly callbacks: RunIndexCallbacks;
}

/**
 * 运行列表页（/）无头状态编排 Hook：
 * - 组合服务端分页（默认 25，10/25/50/100）与客户端当前页快捷筛选（仅同步 URL）
 * - 精确计算作用范围计数（本页匹配数 / 当前页数 / 总条数）
 * - 派生 400 非法 URL 短路、503 缺库及三级空态
 */
export function useRunIndex(): UseRunIndexResult {
  const { route, hrefFor, push, replaceTargetPreservingQuery, resetQueryTo } =
    useRouter();
  const { runsPage, invalidQueryIssues, loading, error, refresh } =
    useRunCatalog();

  const queryValid = route.query.valid;
  const serverFilter = route.query.server;
  const clientFilter = route.query.client;

  const hasActiveServerScope =
    serverFilter.project !== null || serverFilter.checkout !== null;

  const filtered = useMemo(
    () =>
      filterRunsPage(runsPage?.runs ?? [], runsPage?.total ?? 0, clientFilter),
    [clientFilter, runsPage],
  );

  const workflowOptions = useMemo(() => {
    const options = extractWorkflowOptions(runsPage?.runs ?? []);
    if (
      clientFilter.workflow !== null &&
      !options.includes(clientFilter.workflow)
    ) {
      return [...options, clientFilter.workflow];
    }
    return options;
  }, [clientFilter.workflow, runsPage]);

  const rows = useMemo<readonly RunIndexRowViewModel[]>(
    () =>
      filtered.runs.map((run) =>
        toRowViewModel(run, hrefFor({ kind: 'run', runId: run.id })),
      ),
    [filtered.runs, hrefFor],
  );

  const resetHref = useMemo(
    () => hrefFor({ kind: 'runs' }, { resetQuery: true }),
    [hrefFor],
  );

  const clearScopeHref = useMemo(
    () =>
      hrefFor(
        { kind: 'runs' },
        { server: { project: null, checkout: null, page: 1 } },
      ),
    [hrefFor],
  );

  const resetPageHref = useMemo(
    () => hrefFor({ kind: 'runs' }, { server: { page: 1 } }),
    [hrefFor],
  );

  const pagination = useMemo<RunIndexPaginationViewModel>(
    () => ({
      ...buildPaginationMeta({
        page: runsPage?.page ?? serverFilter.page,
        pageSize: serverFilter.pageSize,
        total: runsPage?.total ?? 0,
      }),
      pageSizeOptions: PAGE_SIZES,
    }),
    [runsPage?.page, runsPage?.total, serverFilter.page, serverFilter.pageSize],
  );

  const diagnostic = useMemo<RunIndexDiagnosticState>(() => {
    if (!queryValid) {
      return {
        kind: 'invalid-query',
        issues: invalidQueryIssues,
        resetHref,
      };
    }

    if (error !== null && error !== undefined) {
      if (isApiError(error) && error.kind === 'unavailable') {
        return {
          kind: 'history-unavailable',
          message: error.message,
        };
      }
      if (isApiError(error)) {
        return {
          kind: 'error',
          code: error.code,
          message: error.message,
          isBadRequest: error.kind === 'bad_request',
          resetHref,
        };
      }
      return {
        kind: 'error',
        code: 'unknown_error',
        message: formatApiErrorMessage(error, '加载运行列表失败'),
        isBadRequest: false,
        resetHref,
      };
    }

    if (runsPage === null) {
      return { kind: 'loading' };
    }

    if (runsPage.total === 0) {
      return hasActiveServerScope
        ? { kind: 'empty-scope', clearScopeHref }
        : { kind: 'empty-db' };
    }

    if (runsPage.runs.length === 0) {
      return {
        kind: 'empty-page',
        page: pagination.page,
        totalPages: pagination.totalPages,
        total: pagination.total,
        resetPageHref,
      };
    }

    if (filtered.matchedCount === 0) {
      return { kind: 'empty-filter' };
    }

    return { kind: 'ready' };
  }, [
    clearScopeHref,
    error,
    filtered.matchedCount,
    hasActiveServerScope,
    invalidQueryIssues,
    pagination.page,
    pagination.total,
    pagination.totalPages,
    queryValid,
    resetHref,
    resetPageHref,
    runsPage,
  ]);

  const summaryText = filtered.hasActiveFilters
    ? `本页匹配 ${filtered.matchedCount} / ${filtered.pageCount} 条 · 共 ${filtered.totalCount} 条`
    : `本页 ${filtered.pageCount} 条 · 共 ${filtered.totalCount} 条`;

  const onPageChange = useCallback(
    (nextPage: number) => {
      const clamped = clampPage(nextPage, pagination.totalPages);
      push(hrefFor({ kind: 'runs' }, { server: { page: clamped } }));
    },
    [hrefFor, pagination.totalPages, push],
  );

  const onPageSizeChange = useCallback(
    (nextPageSize: PageSize) => {
      push(
        hrefFor(
          { kind: 'runs' },
          { server: { pageSize: nextPageSize, page: 1 } },
        ),
      );
    },
    [hrefFor, push],
  );

  const onSwitchToPageSize100 = useCallback(() => {
    push(hrefFor({ kind: 'runs' }, { server: { pageSize: 100, page: 1 } }));
  }, [hrefFor, push]);

  const onStatusFilterChange = useCallback(
    (status: RunStatus | null) => {
      push(hrefFor({ kind: 'runs' }, { client: { status } }));
    },
    [hrefFor, push],
  );

  const onAcceptanceFilterChange = useCallback(
    (acceptance: AcceptanceStatus | null) => {
      push(hrefFor({ kind: 'runs' }, { client: { acceptance } }));
    },
    [hrefFor, push],
  );

  const onWorkflowFilterChange = useCallback(
    (workflow: string | null) => {
      push(hrefFor({ kind: 'runs' }, { client: { workflow } }));
    },
    [hrefFor, push],
  );

  const onSearchQueryChange = useCallback(
    (q: string) => {
      replaceTargetPreservingQuery({ kind: 'runs' }, { client: { q } });
    },
    [replaceTargetPreservingQuery],
  );

  const onResetFilters = useCallback(() => {
    push(hrefFor({ kind: 'runs' }, { client: DEFAULT_CLIENT_FILTER }));
  }, [hrefFor, push]);

  const onClearScope = useCallback(() => {
    push(clearScopeHref);
  }, [clearScopeHref, push]);

  const onResetToFirstPage = useCallback(() => {
    push(resetPageHref);
  }, [push, resetPageHref]);

  const onResetInvalidQuery = useCallback(() => {
    resetQueryTo({ kind: 'runs' });
  }, [resetQueryTo]);

  const viewModel = useMemo<RunIndexViewModel>(
    () => ({
      diagnostic,
      refreshing: loading && runsPage !== null,
      rows,
      pagination,
      filters: {
        status: clientFilter.status,
        acceptance: clientFilter.acceptance,
        workflow: clientFilter.workflow,
        q: clientFilter.q,
        statusOptions: RUN_STATUS_OPTIONS,
        acceptanceOptions: ACCEPTANCE_OPTIONS,
        workflowOptions,
      },
      scope: {
        matchedCount: filtered.matchedCount,
        pageCount: filtered.pageCount,
        totalCount: filtered.totalCount,
        hasActiveClientFilters: filtered.hasActiveFilters,
        hasActiveServerScope,
        summaryText,
      },
    }),
    [
      clientFilter.acceptance,
      clientFilter.q,
      clientFilter.status,
      clientFilter.workflow,
      diagnostic,
      filtered.hasActiveFilters,
      filtered.matchedCount,
      filtered.pageCount,
      filtered.totalCount,
      hasActiveServerScope,
      loading,
      pagination,
      rows,
      runsPage,
      summaryText,
      workflowOptions,
    ],
  );

  const callbacks = useMemo<RunIndexCallbacks>(
    () => ({
      onPageChange,
      onPageSizeChange,
      onSwitchToPageSize100,
      onStatusFilterChange,
      onAcceptanceFilterChange,
      onWorkflowFilterChange,
      onSearchQueryChange,
      onResetFilters,
      onClearScope,
      onResetToFirstPage,
      onResetInvalidQuery,
      onRefresh: refresh,
    }),
    [
      onAcceptanceFilterChange,
      onClearScope,
      onPageChange,
      onPageSizeChange,
      onResetFilters,
      onResetInvalidQuery,
      onResetToFirstPage,
      onSearchQueryChange,
      onStatusFilterChange,
      onSwitchToPageSize100,
      onWorkflowFilterChange,
      refresh,
    ],
  );

  return { viewModel, callbacks };
}
