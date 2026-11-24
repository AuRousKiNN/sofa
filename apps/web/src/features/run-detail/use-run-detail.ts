import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchRunDetail, isApiError } from '../../api';
import type {
  ApiErrorKind,
  AttemptDetail,
  RunDetail,
  RunSummary,
  StageDetail,
} from '../../api';
import {
  buildStageMatrix,
  computeElapsedMs,
  extractRequestSummary,
  filterRunsPage,
  formatDurationMs,
  formatTimestamp,
  formatTokens,
  getRoundGateStages,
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
  RunDetailViewModel,
  RunHeaderViewModel,
  RunSidebarItemViewModel,
  RunSidebarViewModel,
  StageMatrixCellViewModel,
  StageMatrixRowViewModel,
  StageMatrixViewModel,
} from './contracts';

const LIVE_DETAIL_POLL_MS = 1500;
const RETRY_DETAIL_POLL_MS = 10_000;

function formatErrorMessage(error: unknown): string | null {
  if (error === null || error === undefined) return null;
  if (isApiError(error)) return error.message;
  if (error instanceof Error) return error.message;
  return '加载运行列表失败';
}

function buildHeaderViewModel(detail: RunDetail): RunHeaderViewModel {
  const requestSummary = extractRequestSummary(
    detail.request,
    detail.specification,
  );
  const short = shortId(detail.id);
  const usageSummary = summarizeUsage(detail.usage);
  const elapsedMs = computeElapsedMs(
    detail.startedAt,
    detail.endedAt,
    detail.status === 'running' ? Date.now() : undefined,
  );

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
  };
}

function buildMatrixViewModel(
  runId: string,
  matrix: StageMatrix,
  selectedAttemptId: string | null,
  defaultAttemptId: string | null,
  collapsed: boolean,
  hrefFor: (target: RouteTarget) => string,
): StageMatrixViewModel {
  const rows: StageMatrixRowViewModel[] = matrix.rounds.map((row) => {
    const cells: Record<string, StageMatrixCellViewModel> = {};
    for (const [key, cell] of Object.entries(row.cells)) {
      const selected =
        selectedAttemptId !== null &&
        cell.attempts.some((entry) => entry.attemptId === selectedAttemptId);
      const targetAttemptId = selected
        ? selectedAttemptId
        : cell.latestAttemptId;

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
      };
    }

    return {
      round: row.round,
      roundLabel: row.round === 0 ? '基准' : `第 ${row.round} 轮`,
      cells,
    };
  });

  return {
    columns: matrix.columns,
    rows,
    collapsed,
    defaultAttemptId,
    selectedAttemptId,
  };
}

function summaryToSidebarItem(
  run: RunSummary,
  currentRunId: string,
  href: string,
): RunSidebarItemViewModel {
  const requestSummary = extractRequestSummary(run.request, run.specification);
  const short = shortId(run.id);

  return {
    runId: run.id,
    shortId: short,
    pinned: false,
    pinnedLabel: null,
    active: run.id === currentRunId,
    href,
    status: normalizeDomainStatus(run.status),
    statusPresentation: getStatusPresentation(run.status, 'execution'),
    workflow: run.workflow,
    projectLabel: run.project ?? truncatePathMiddle(run.checkout, 24),
    elapsedLabel: formatDurationMs(run.elapsedMs),
    title: requestSummary ?? short,
    showShortId: requestSummary !== null,
    stageProgressText: `${run.stageProgress.completed}/${run.stageProgress.total} 阶段`,
    acceptance: normalizeDomainStatus(run.acceptance),
    acceptancePresentation: getStatusPresentation(run.acceptance, 'judgment'),
  };
}

function detailToPinnedSidebarItem(
  detail: RunDetail,
  href: string,
): RunSidebarItemViewModel {
  const requestSummary = extractRequestSummary(
    detail.request,
    detail.specification,
  );
  const short = shortId(detail.id);
  const completedStages = detail.stages.filter(
    (stage) => stage.status === 'completed',
  ).length;
  const elapsedMs = computeElapsedMs(
    detail.startedAt,
    detail.endedAt,
    detail.status === 'running' ? Date.now() : undefined,
  );

  return {
    runId: detail.id,
    shortId: short,
    pinned: true,
    pinnedLabel: '当前查看',
    active: true,
    href,
    status: normalizeDomainStatus(detail.status),
    statusPresentation: getStatusPresentation(detail.status, 'execution'),
    workflow: detail.workflow,
    projectLabel: detail.project ?? truncatePathMiddle(detail.checkout, 24),
    elapsedLabel: formatDurationMs(elapsedMs),
    title: requestSummary ?? short,
    showShortId: requestSummary !== null,
    stageProgressText: `${completedStages}/${detail.stages.length} 阶段`,
    acceptance: normalizeDomainStatus(detail.acceptance),
    acceptancePresentation: getStatusPresentation(
      detail.acceptance,
      'judgment',
    ),
  };
}

export interface UseRunDetailOptions {
  readonly runId: string;
  readonly selectedAttemptId: string | null;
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
}: UseRunDetailOptions): UseRunDetailResult {
  const { route, hrefFor, push, replace } = useRouter();
  const catalog = useRunCatalog();

  const [matrixCollapsed, setMatrixCollapsed] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const lastErrorRef = useRef<{
    readonly runId: string;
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

  const defaultAttemptId = useMemo<string | null>(
    () => (detail ? selectDefaultAttemptId(detail) : null),
    [detail],
  );

  useEffect(() => {
    if (
      route.target.kind === 'run' &&
      route.target.runId === runId &&
      selectedAttemptId === null &&
      detail !== null &&
      defaultAttemptId !== null
    ) {
      replace(
        hrefFor({
          kind: 'attempt',
          runId,
          attemptId: defaultAttemptId,
        }),
      );
    }
  }, [
    defaultAttemptId,
    detail,
    hrefFor,
    replace,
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
        message:
          detailError instanceof Error
            ? detailError.message
            : '加载运行详情失败',
      };
    }

    if (detail === null) {
      return { kind: 'loading' };
    }

    return { kind: 'ready' };
  }, [detail, detailError, runId]);

  const header = useMemo<RunHeaderViewModel | null>(
    () => (detail ? buildHeaderViewModel(detail) : null),
    [detail],
  );

  const matrix = useMemo<StageMatrixViewModel | null>(() => {
    if (!detail || !rawMatrix) return null;
    return buildMatrixViewModel(
      runId,
      rawMatrix,
      selectedAttemptId,
      defaultAttemptId,
      matrixCollapsed,
      hrefFor,
    );
  }, [
    defaultAttemptId,
    detail,
    hrefFor,
    matrixCollapsed,
    rawMatrix,
    runId,
    selectedAttemptId,
  ]);

  const selectedStageAndAttempt = useMemo<{
    stage: StageDetail | null;
    attempt: AttemptDetail | null;
    stageAttempts: readonly MatrixAttemptEntry[];
  }>(() => {
    if (!detail || !selectedAttemptId) {
      return { stage: null, attempt: null, stageAttempts: [] };
    }
    for (const stage of detail.stages) {
      const attempt = stage.attempts.find(
        (entry) => entry.id === selectedAttemptId,
      );
      if (attempt) {
        const roundRow = rawMatrix?.rounds.find(
          (row) => row.round === stage.round,
        );
        const cell = roundRow?.cells[stage.key];
        return {
          stage,
          attempt,
          stageAttempts: cell?.attempts ?? [],
        };
      }
    }
    return { stage: null, attempt: null, stageAttempts: [] };
  }, [detail, rawMatrix, selectedAttemptId]);

  const sameRoundGates = useMemo(
    () =>
      detail && selectedStageAndAttempt.stage
        ? getRoundGateStages(detail, selectedStageAndAttempt.stage.round)
        : [],
    [detail, selectedStageAndAttempt.stage],
  );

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

    const page = runsPage?.page ?? route.query.server.page;
    const pageSize = route.query.server.pageSize;
    const total = runsPage?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    return {
      open: sidebarOpen,
      q: route.query.client.q,
      loading: catalog.loading,
      error: formatErrorMessage(catalog.error),
      invalidQueryIssues: catalog.invalidQueryIssues,
      backToIndexHref: hrefFor({ kind: 'runs' }),
      items,
      pagination: {
        page,
        pageSize,
        total,
        totalPages,
        canPrevPage: page > 1,
        canNextPage: page < totalPages,
      },
    };
  }, [
    catalog.error,
    catalog.invalidQueryIssues,
    catalog.loading,
    catalog.runsPage,
    detail,
    hrefFor,
    route.query.client,
    route.query.server.page,
    route.query.server.pageSize,
    runId,
    sidebarOpen,
  ]);

  const currentRunTarget = useCallback(
    (attemptId: string | null): RouteTarget =>
      attemptId !== null
        ? { kind: 'attempt', runId, attemptId }
        : { kind: 'run', runId },
    [runId],
  );

  const onSelectAttempt = useCallback(
    (attemptId: string) => {
      push(hrefFor({ kind: 'attempt', runId, attemptId }));
    },
    [hrefFor, push, runId],
  );

  const onSelectDefaultAttempt = useCallback(() => {
    if (defaultAttemptId === null) return;
    push(hrefFor({ kind: 'attempt', runId, attemptId: defaultAttemptId }));
  }, [defaultAttemptId, hrefFor, push, runId]);

  const onToggleMatrixCollapsed = useCallback(() => {
    setMatrixCollapsed((prev) => !prev);
  }, []);

  const onToggleSidebar = useCallback(() => {
    setSidebarOpen((prev) => !prev);
  }, []);

  const onCloseSidebar = useCallback(() => {
    setSidebarOpen(false);
  }, []);

  const onSidebarSearchChange = useCallback(
    (q: string) => {
      replace(hrefFor(currentRunTarget(selectedAttemptId), { client: { q } }));
    },
    [currentRunTarget, hrefFor, replace, selectedAttemptId],
  );

  const onSidebarPageChange = useCallback(
    (nextPage: number) => {
      const clamped = Math.max(
        1,
        Math.min(sidebar.pagination.totalPages, Math.floor(nextPage)),
      );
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

  const onRefresh = useCallback(() => {
    refreshDetail();
    catalog.refresh();
  }, [catalog, refreshDetail]);

  const viewModel = useMemo<RunDetailViewModel>(
    () => ({
      diagnostic,
      refreshing: detailLoading && detail !== null,
      runId,
      selectedAttemptId,
      defaultAttemptId,
      detail,
      selectedStage: selectedStageAndAttempt.stage,
      selectedAttempt: selectedStageAndAttempt.attempt,
      sameRoundGates,
      stageAttempts: selectedStageAndAttempt.stageAttempts,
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
      matrix,
      runId,
      sameRoundGates,
      selectedAttemptId,
      selectedStageAndAttempt.attempt,
      selectedStageAndAttempt.stage,
      selectedStageAndAttempt.stageAttempts,
      sidebar,
    ],
  );

  const callbacks = useMemo<RunDetailCallbacks>(
    () => ({
      onSelectAttempt,
      onSelectDefaultAttempt,
      onToggleMatrixCollapsed,
      onToggleSidebar,
      onCloseSidebar,
      onSidebarSearchChange,
      onSidebarPageChange,
      onRefresh,
    }),
    [
      onCloseSidebar,
      onRefresh,
      onSelectAttempt,
      onSelectDefaultAttempt,
      onSidebarPageChange,
      onSidebarSearchChange,
      onToggleMatrixCollapsed,
      onToggleSidebar,
    ],
  );

  return { viewModel, callbacks };
}
