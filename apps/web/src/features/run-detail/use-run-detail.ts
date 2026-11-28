import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchRunDetail, formatApiErrorMessage, isApiError } from '../../api';
import type {
  ApiErrorKind,
  AttemptId,
  RunDetail,
  RunId,
  RunSummary,
} from '../../api';
import {
  asRecord,
  buildPaginationMeta,
  buildStageMatrix,
  clampPage,
  computeElapsedMs,
  extractRequestSummary,
  filterRunsPage,
  formatDurationMs,
  formatTimestamp,
  formatTokens,
  getStageMeta,
  getStatusPresentation,
  nonEmptyString,
  normalizeDomainStatus,
  selectDefaultAttemptId,
  shortId,
  summarizeUsage,
  truncatePathMiddle,
} from '../../domain';
import type { MatrixAttemptEntry, StageMatrix } from '../../domain';
import { useRouter } from '../../router';
import type { RouteTarget } from '../../router';
import { usePolling, useRunCatalog } from '../../state';
import type {
  RunDetailCallbacks,
  RunDetailDiagnosticState,
  RunDetailInvalidQueryViewModel,
  RunDetailViewModel,
  RunExecutionFilterOption,
  RunHeaderViewModel,
  RunSidebarItemViewModel,
  RunSidebarViewModel,
  StageMatrixAttemptCardViewModel,
  StageMatrixCellViewModel,
  StageMatrixRowViewModel,
  StageMatrixViewModel,
} from './contracts';

const LIVE_DETAIL_POLL_MS = 1500;
const RETRY_DETAIL_POLL_MS = 10_000;

function buildHeaderViewModel(
  detail: RunDetail,
  selectedExecutionAttempt: number | null,
): RunHeaderViewModel {
  const requestSummary = extractRequestSummary(
    detail.request,
    detail.specification,
  );
  const short = shortId(detail.id);
  const usageSummary = summarizeUsage(detail.usage);
  const elapsedMs = computeElapsedMs({
    startedAt: detail.startedAt,
    endedAt: detail.endedAt,
    nowMs: detail.status === 'running' ? Date.now() : undefined,
  });

  const executions: RunExecutionFilterOption[] = [...detail.executions]
    .sort((a, b) => a.attempt - b.attempt)
    .map((ex) => ({
      id: ex.id,
      attempt: ex.attempt,
      statusLabel: getStatusPresentation(ex.status, 'execution').label,
    }));

  return {
    runId: detail.id,
    shortId: short,
    workflow: detail.workflow,
    status: normalizeDomainStatus(detail.status),
    statusPresentation: getStatusPresentation(detail.status, 'execution'),
    acceptance: normalizeDomainStatus(detail.acceptance),
    acceptancePresentation: getStatusPresentation(
      detail.acceptance,
      'judgment',
    ),
    observation: nonEmptyString(detail.observation),
    requestSummary,
    displayTitle: requestSummary ?? short,
    specification: detail.specification,
    project: detail.project,
    projectKind: detail.project !== null ? 'explicit' : 'checkout',
    projectLabel: detail.project ?? truncatePathMiddle(detail.checkout),
    checkout: detail.checkout,
    checkoutDisplay: truncatePathMiddle(detail.checkout),
    startedAt: detail.startedAt,
    startedAtLabel: formatTimestamp(detail.startedAt),
    endedAt: detail.endedAt,
    endedAtLabel: formatTimestamp(detail.endedAt),
    elapsedMs,
    elapsedLabel: formatDurationMs(elapsedMs),
    error: nonEmptyString(detail.error),
    usageSummary,
    totalTokensLabel: formatTokens(usageSummary?.tokens.total),
    executionCount: detail.executions.length,
    stageCount: detail.stages.length,
    executions,
    selectedExecutionAttempt,
  };
}

function extractAttemptMetaLabel(entry: MatrixAttemptEntry): string | null {
  const result = asRecord(entry.attempt.result);
  if (!result) return null;

  const usage = summarizeUsage(result.usage);
  if (usage !== null && usage.tokens.total !== null) {
    return formatTokens(usage.tokens.total);
  }

  const commitSha =
    nonEmptyString(result.commitSha) ?? nonEmptyString(result.sha);
  if (commitSha !== null) {
    return commitSha.slice(0, 7);
  }

  if (Array.isArray(result.checks) && result.checks.length > 0) {
    const passed = result.checks.filter((item) => {
      const rec = asRecord(item);
      return rec?.passed === true;
    }).length;
    return `${passed}/${result.checks.length}`;
  }

  return null;
}

interface BuildMatrixViewModelParams {
  readonly runId: RunId;
  readonly detail: RunDetail;
  readonly matrix: StageMatrix;
  readonly selectedAttemptId: AttemptId | null;
  readonly selectedExecutionAttempt: number | null;
  readonly collapsed: boolean;
  readonly hrefFor: (target: RouteTarget) => string;
}

function buildMatrixViewModel({
  runId,
  detail,
  matrix,
  selectedAttemptId,
  selectedExecutionAttempt,
  collapsed,
  hrefFor,
}: BuildMatrixViewModelParams): StageMatrixViewModel {
  const executionAttemptById = new Map<string, number>(
    detail.executions.map((ex) => [ex.id, ex.attempt]),
  );

  const rows: StageMatrixRowViewModel[] = matrix.rounds.map((row) => {
    const cells: Record<string, StageMatrixCellViewModel> = {};
    const roundExecSet = new Set<number>();

    for (const [key, cell] of Object.entries(row.cells)) {
      const selected =
        selectedAttemptId !== null &&
        cell.attempts.some((entry) => entry.attemptId === selectedAttemptId);
      const targetAttemptId = selected
        ? selectedAttemptId
        : cell.latestAttemptId;

      const attemptCards: StageMatrixAttemptCardViewModel[] = cell.attempts.map(
        (entry) => {
          const execAttempt =
            executionAttemptById.get(entry.executionId) ?? null;
          if (execAttempt !== null) {
            roundExecSet.add(execAttempt);
          }
          const durationMs = computeElapsedMs({
            startedAt: entry.startedAt,
            endedAt: entry.endedAt,
            nowMs: entry.status === 'running' ? Date.now() : undefined,
          });
          return {
            attemptId: entry.attemptId,
            attemptNumber: entry.attemptNumber,
            executionAttempt: execAttempt,
            status: entry.status,
            statusPresentation: getStatusPresentation(entry.status),
            durationLabel: formatDurationMs(durationMs),
            metaLabel: extractAttemptMetaLabel(entry),
            selected: selectedAttemptId === entry.attemptId,
            dimmed:
              selectedExecutionAttempt !== null &&
              execAttempt !== null &&
              execAttempt !== selectedExecutionAttempt,
            href: hrefFor({
              kind: 'attempt',
              runId,
              attemptId: entry.attemptId,
            }),
          };
        },
      );

      cells[key] = {
        stageId: cell.stageId,
        stageKey: cell.stageKey,
        stageLabel: getStageMeta(cell.stageKey).shortLabel,
        round: cell.round,
        status: cell.status,
        statusPresentation: getStatusPresentation(cell.status),
        attemptCount: cell.attemptCount,
        latestAttemptId: cell.latestAttemptId,
        targetAttemptId,
        selected,
        href:
          cell.latestAttemptId !== null
            ? hrefFor({
                kind: 'attempt',
                runId,
                attemptId: cell.latestAttemptId,
              })
            : null,
        attempts: cell.attempts,
        attemptCards,
      };
    }

    return {
      round: row.round,
      roundLabel: row.round === 0 ? '基准' : `第 ${row.round} 轮`,
      executions: [...roundExecSet].sort((a, b) => a - b),
      cells,
    };
  });

  return {
    columns: matrix.columns,
    rows,
    collapsed,
  };
}

interface BuildSidebarItemParams {
  readonly runId: RunId;
  readonly request: unknown;
  readonly specification: string | null;
  readonly status: RunDetail['status'];
  readonly acceptance: RunDetail['acceptance'];
  readonly workflow: string;
  readonly project: string | null;
  readonly checkout: string;
  readonly elapsedMs: number | null;
  readonly completedStages: number;
  readonly totalStages: number;
  readonly pinned: boolean;
  readonly active: boolean;
  readonly href: string;
}

function buildSidebarItem({
  runId,
  request,
  specification,
  status,
  acceptance,
  workflow,
  project,
  checkout,
  elapsedMs,
  completedStages,
  totalStages,
  pinned,
  active,
  href,
}: BuildSidebarItemParams): RunSidebarItemViewModel {
  const requestSummary = extractRequestSummary(request, specification);
  const short = shortId(runId);

  return {
    runId,
    shortId: short,
    pinned,
    pinnedLabel: pinned ? '当前查看' : null,
    active,
    href,
    status: normalizeDomainStatus(status),
    statusPresentation: getStatusPresentation(status, 'execution'),
    workflow,
    projectLabel: project ?? truncatePathMiddle(checkout, 24),
    elapsedLabel: formatDurationMs(elapsedMs),
    title: requestSummary ?? short,
    showShortId: requestSummary !== null,
    stageProgressText: `${completedStages}/${totalStages} 阶段`,
    acceptance: normalizeDomainStatus(acceptance),
    acceptancePresentation: getStatusPresentation(acceptance, 'judgment'),
  };
}

function summaryToSidebarItem(
  run: RunSummary,
  currentRunId: RunId,
  href: string,
): RunSidebarItemViewModel {
  return buildSidebarItem({
    runId: run.id,
    request: run.request,
    specification: run.specification,
    status: run.status,
    acceptance: run.acceptance,
    workflow: run.workflow,
    project: run.project,
    checkout: run.checkout,
    elapsedMs: run.elapsedMs,
    completedStages: run.stageProgress.completed,
    totalStages: run.stageProgress.total,
    pinned: false,
    active: run.id === currentRunId,
    href,
  });
}

function detailToPinnedSidebarItem(
  detail: RunDetail,
  href: string,
): RunSidebarItemViewModel {
  const completedStages = detail.stages.filter(
    (stage) => stage.status === 'completed',
  ).length;
  const elapsedMs = computeElapsedMs({
    startedAt: detail.startedAt,
    endedAt: detail.endedAt,
    nowMs: detail.status === 'running' ? Date.now() : undefined,
  });

  return buildSidebarItem({
    runId: detail.id,
    request: detail.request,
    specification: detail.specification,
    status: detail.status,
    acceptance: detail.acceptance,
    workflow: detail.workflow,
    project: detail.project,
    checkout: detail.checkout,
    elapsedMs,
    completedStages,
    totalStages: detail.stages.length,
    pinned: true,
    active: true,
    href,
  });
}

export interface MobileSidebarControl {
  readonly open: boolean;
  readonly onClose: () => void;
}

export interface UseRunDetailOptions {
  readonly runId: RunId;
  readonly selectedAttemptId: AttemptId | null;
  readonly mobileSidebar?: MobileSidebarControl | undefined;
}

export interface UseRunDetailResult {
  readonly viewModel: RunDetailViewModel;
  readonly callbacks: RunDetailCallbacks;
}

/**
 * 运行详情页（/runs/:id 与 /runs/:id/attempts/:attemptId）无头状态编排 Hook：
 * - 按 runId 拉取并自适应轮询运行详情（running 1.5s，终结态停止轮询）
 * - 构建运行摘要头与方案 B 轮次 × 阶段矩阵，并计算默认聚焦尝试
 * - 直接访问 /runs/:id 时通过 replaceState 自动聚焦默认尝试；点击单元格通过 pushState 切换并保留查询参数
 * - 复用运行目录缓存驱动左侧可折叠窄栏（含直链不在当前页时的「当前查看」置顶项）
 */
export function useRunDetail({
  runId,
  selectedAttemptId,
  mobileSidebar,
}: UseRunDetailOptions): UseRunDetailResult {
  const { route, hrefFor, push, replaceTargetPreservingQuery, resetQueryTo } =
    useRouter();
  const catalog = useRunCatalog();

  const [matrixCollapsed, setMatrixCollapsed] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [executionFilterState, setExecutionFilterState] = useState<{
    readonly runId: RunId;
    readonly attempt: number | null;
  }>({ runId, attempt: null });
  const selectedExecutionAttempt =
    executionFilterState.runId === runId ? executionFilterState.attempt : null;
  const mobileSidebarOpen = mobileSidebar?.open ?? false;
  const controlledOnCloseMobileSidebar = mobileSidebar?.onClose;

  const lastErrorRef = useRef<{
    readonly runId: RunId;
    readonly kind: ApiErrorKind;
  } | null>(null);

  const detailFetcher = useCallback(
    async (signal: AbortSignal): Promise<RunDetail> => {
      try {
        const result = await fetchRunDetail(runId, signal);
        lastErrorRef.current = null;
        return result;
      } catch (cause) {
        if (isApiError(cause)) {
          lastErrorRef.current = { runId, kind: cause.kind };
        }
        throw cause;
      }
    },
    [runId],
  );

  const resolveDetailInterval = useCallback(
    (current: RunDetail | null): number | false => {
      if (current !== null) {
        return current.status === 'running' ? LIVE_DETAIL_POLL_MS : false;
      }
      if (
        lastErrorRef.current?.runId === runId &&
        lastErrorRef.current.kind === 'not_found'
      ) {
        return false;
      }
      return RETRY_DETAIL_POLL_MS;
    },
    [runId],
  );

  const {
    data: rawDetail,
    error: detailError,
    loading: detailLoading,
    refresh: refreshDetail,
  } = usePolling<RunDetail>({
    enabled: Boolean(runId),
    intervalMs: resolveDetailInterval,
    fetcher: detailFetcher,
    resetOnFetcherChange: true,
  });

  const detail = rawDetail?.id === runId ? rawDetail : null;

  const rawMatrix = useMemo<StageMatrix | null>(
    () => (detail ? buildStageMatrix(detail) : null),
    [detail],
  );

  const defaultAttemptId = useMemo<AttemptId | null>(
    () => (detail ? selectDefaultAttemptId(detail) : null),
    [detail],
  );

  useEffect(() => {
    if (
      route.query.valid &&
      route.target.kind === 'run' &&
      route.target.runId === runId &&
      selectedAttemptId === null &&
      detail !== null &&
      defaultAttemptId !== null
    ) {
      replaceTargetPreservingQuery({
        kind: 'attempt',
        runId,
        attemptId: defaultAttemptId,
      });
    }
  }, [
    defaultAttemptId,
    detail,
    replaceTargetPreservingQuery,
    route.query.valid,
    route.target,
    runId,
    selectedAttemptId,
  ]);

  const diagnostic = useMemo<RunDetailDiagnosticState>(() => {
    if (detailError !== null && detailError !== undefined) {
      if (isApiError(detailError) && detailError.kind === 'not_found') {
        return {
          kind: 'not-found',
          runId,
          message: detailError.message,
        };
      }
      if (isApiError(detailError) && detailError.kind === 'unavailable') {
        return {
          kind: 'history-unavailable',
          message: detailError.message,
        };
      }
      if (isApiError(detailError)) {
        return {
          kind: 'error',
          code: detailError.code,
          message: detailError.message,
        };
      }
      return {
        kind: 'error',
        code: 'unknown_error',
        message: formatApiErrorMessage(detailError, '加载运行详情失败'),
      };
    }

    if (detail === null) {
      return { kind: 'loading' };
    }

    return { kind: 'ready' };
  }, [detail, detailError, runId]);

  const resetQueryHref = useMemo(
    () => hrefFor({ kind: 'runs' }, { resetQuery: true }),
    [hrefFor],
  );

  const invalidQuery = useMemo<RunDetailInvalidQueryViewModel | null>(
    () =>
      !route.query.valid
        ? {
            issues: route.query.issues,
            resetHref: resetQueryHref,
          }
        : null,
    [resetQueryHref, route.query],
  );

  const header = useMemo<RunHeaderViewModel | null>(
    () =>
      detail ? buildHeaderViewModel(detail, selectedExecutionAttempt) : null,
    [detail, selectedExecutionAttempt],
  );

  const matrix = useMemo<StageMatrixViewModel | null>(() => {
    if (!detail || !rawMatrix) return null;
    return buildMatrixViewModel({
      runId,
      detail,
      matrix: rawMatrix,
      selectedAttemptId,
      selectedExecutionAttempt,
      collapsed: matrixCollapsed,
      hrefFor,
    });
  }, [
    detail,
    hrefFor,
    matrixCollapsed,
    rawMatrix,
    runId,
    selectedAttemptId,
    selectedExecutionAttempt,
  ]);

  const sidebar = useMemo<RunSidebarViewModel>(() => {
    const runsPage = catalog.runsPage;
    const filtered = filterRunsPage(
      runsPage?.runs ?? [],
      runsPage?.total ?? 0,
      route.query.client,
    );

    const catalogItems = filtered.runs.map((run) =>
      summaryToSidebarItem(run, runId, hrefFor({ kind: 'run', runId: run.id })),
    );

    const hasCurrentInCatalog = catalogItems.some(
      (item) => item.runId === runId,
    );
    const items: RunSidebarItemViewModel[] =
      !hasCurrentInCatalog && detail !== null
        ? [
            detailToPinnedSidebarItem(
              detail,
              hrefFor({ kind: 'run', runId: detail.id }),
            ),
            ...catalogItems,
          ]
        : catalogItems;

    const pagination = buildPaginationMeta({
      page: runsPage?.page ?? route.query.server.page,
      pageSize: route.query.server.pageSize,
      total: runsPage?.total ?? 0,
    });

    return {
      desktopOpen: desktopSidebarOpen,
      mobileOpen: mobileSidebarOpen,
      q: route.query.client.q,
      loading: catalog.loading,
      error:
        catalog.error !== null && catalog.error !== undefined
          ? formatApiErrorMessage(catalog.error, '加载运行列表失败')
          : null,
      invalidQueryIssues: catalog.invalidQueryIssues,
      backToIndexHref: hrefFor({ kind: 'runs' }),
      items,
      pagination,
    };
  }, [
    catalog.error,
    catalog.invalidQueryIssues,
    catalog.loading,
    catalog.runsPage,
    desktopSidebarOpen,
    detail,
    hrefFor,
    mobileSidebarOpen,
    route.query.client,
    route.query.server.page,
    route.query.server.pageSize,
    runId,
  ]);

  const currentRunTarget = useCallback(
    (attemptId: AttemptId | null): RouteTarget =>
      attemptId !== null
        ? { kind: 'attempt', runId, attemptId }
        : { kind: 'run', runId },
    [runId],
  );

  const onSelectAttempt = useCallback(
    (attemptId: AttemptId) => {
      push(hrefFor({ kind: 'attempt', runId, attemptId }));
    },
    [hrefFor, push, runId],
  );

  const onSelectDefaultAttempt = useCallback(() => {
    if (defaultAttemptId === null) return;
    push(hrefFor({ kind: 'attempt', runId, attemptId: defaultAttemptId }));
  }, [defaultAttemptId, hrefFor, push, runId]);

  const onSelectExecutionFilter = useCallback(
    (attempt: number | null) => {
      setExecutionFilterState({ runId, attempt });
    },
    [runId],
  );

  const onToggleMatrixCollapsed = useCallback(() => {
    setMatrixCollapsed((prev) => !prev);
  }, []);

  const onToggleDesktopSidebar = useCallback(() => {
    setDesktopSidebarOpen((prev) => !prev);
  }, []);

  const onCloseMobileSidebar = useCallback(() => {
    controlledOnCloseMobileSidebar?.();
  }, [controlledOnCloseMobileSidebar]);

  const onSidebarSearchChange = useCallback(
    (q: string) => {
      replaceTargetPreservingQuery(currentRunTarget(selectedAttemptId), {
        client: { q },
      });
    },
    [currentRunTarget, replaceTargetPreservingQuery, selectedAttemptId],
  );

  const onSidebarPageChange = useCallback(
    (nextPage: number) => {
      const clamped = clampPage(nextPage, sidebar.pagination.totalPages);
      push(
        hrefFor(currentRunTarget(selectedAttemptId), {
          server: { page: clamped },
        }),
      );
    },
    [
      currentRunTarget,
      hrefFor,
      push,
      selectedAttemptId,
      sidebar.pagination.totalPages,
    ],
  );

  const onResetInvalidQuery = useCallback(() => {
    resetQueryTo({ kind: 'runs' });
  }, [resetQueryTo]);

  const onRefresh = useCallback(() => {
    refreshDetail();
    catalog.refresh();
  }, [catalog, refreshDetail]);

  const viewModel = useMemo<RunDetailViewModel>(
    () => ({
      diagnostic,
      invalidQuery,
      refreshing: detailLoading && detail !== null,
      runId,
      selectedAttemptId,
      defaultAttemptId,
      detail,
      header,
      matrix,
      sidebar,
    }),
    [
      defaultAttemptId,
      detail,
      detailLoading,
      diagnostic,
      header,
      invalidQuery,
      matrix,
      runId,
      selectedAttemptId,
      sidebar,
    ],
  );

  const callbacks = useMemo<RunDetailCallbacks>(
    () => ({
      onSelectAttempt,
      onSelectDefaultAttempt,
      onSelectExecutionFilter,
      onToggleMatrixCollapsed,
      onToggleDesktopSidebar,
      onCloseMobileSidebar,
      onSidebarSearchChange,
      onSidebarPageChange,
      onResetInvalidQuery,
      onRefresh,
    }),
    [
      onCloseMobileSidebar,
      onRefresh,
      onResetInvalidQuery,
      onSelectAttempt,
      onSelectDefaultAttempt,
      onSelectExecutionFilter,
      onSidebarPageChange,
      onSidebarSearchChange,
      onToggleDesktopSidebar,
      onToggleMatrixCollapsed,
    ],
  );

  return { viewModel, callbacks };
}
