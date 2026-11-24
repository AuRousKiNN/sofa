import type { AcceptanceStatus, RunStatus, RunSummary } from '../api/schemas';
import { extractRequestSummary } from './format';

export interface RunQuickFilter {
  readonly status: RunStatus | null;
  readonly acceptance: AcceptanceStatus | null;
  readonly workflow: string | null;
  readonly q: string;
}

export interface FilteredRunsResult {
  readonly runs: readonly RunSummary[];
  readonly matchedCount: number;
  readonly pageCount: number;
  readonly totalCount: number;
  readonly hasActiveFilters: boolean;
}

const CANONICAL_WORKFLOW_ORDER = [
  'scout',
  'plan',
  'decompose',
  'plan-decompose',
  'build',
] as const;

const WORKFLOW_ORDER_INDEX = new Map<string, number>(
  CANONICAL_WORKFLOW_ORDER.map((wf, index) => [wf, index]),
);

function matchesQuickQuery(run: RunSummary, needle: string): boolean {
  if (!needle) return true;
  const summary = extractRequestSummary(run.request, run.specification);
  const candidates = [
    run.id,
    summary,
    run.specification,
    run.checkout,
    run.error,
  ];
  return candidates.some(
    (value) =>
      value !== null &&
      value !== undefined &&
      value.toLowerCase().includes(needle),
  );
}

/**
 * 对当前已加载运行分页执行客户端快捷筛选，并计算精确的作用范围计数。
 * 关键词 q 匹配 id / 需求摘要（含 specification）/ checkout / error。
 */
export function filterRunsPage(
  runs: readonly RunSummary[],
  totalCount: number,
  filter: RunQuickFilter,
): FilteredRunsResult {
  const needle = filter.q.trim().toLowerCase();
  const hasActiveFilters =
    filter.status !== null ||
    filter.acceptance !== null ||
    filter.workflow !== null ||
    needle.length > 0;

  const matched = runs.filter((run) => {
    if (filter.status !== null && run.status !== filter.status) {
      return false;
    }
    if (filter.acceptance !== null && run.acceptance !== filter.acceptance) {
      return false;
    }
    if (filter.workflow !== null && run.workflow !== filter.workflow) {
      return false;
    }
    return matchesQuickQuery(run, needle);
  });

  return {
    runs: matched,
    matchedCount: matched.length,
    pageCount: runs.length,
    totalCount: Math.max(0, totalCount),
    hasActiveFilters,
  };
}

/** 从当前运行分页提取去重并有序的工作流筛选选项。 */
export function extractWorkflowOptions(runs: readonly RunSummary[]): string[] {
  const unique = new Set<string>();
  for (const run of runs) {
    const wf = run.workflow.trim();
    if (wf) unique.add(wf);
  }
  return [...unique].sort((a, b) => {
    const rankA = WORKFLOW_ORDER_INDEX.get(a);
    const rankB = WORKFLOW_ORDER_INDEX.get(b);
    if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
    if (rankA !== undefined) return -1;
    if (rankB !== undefined) return 1;
    return a.localeCompare(b);
  });
}

export interface PaginationMeta<TPageSize extends number = number> {
  readonly page: number;
  readonly pageSize: TPageSize;
  readonly total: number;
  readonly totalPages: number;
  readonly canPrevPage: boolean;
  readonly canNextPage: boolean;
}

/** 根据当前页码、每页条数与总数计算确定性分页元信息。 */
export function buildPaginationMeta<TPageSize extends number>({
  page,
  pageSize,
  total,
}: {
  readonly page: number;
  readonly pageSize: TPageSize;
  readonly total: number;
}): PaginationMeta<TPageSize> {
  const safeTotal = Math.max(0, total);
  const totalPages = Math.max(1, Math.ceil(safeTotal / pageSize));
  return {
    page,
    pageSize,
    total: safeTotal,
    totalPages,
    canPrevPage: page > 1,
    canNextPage: page < totalPages,
  };
}

/** 将目标页码限制在 `[1, totalPages]` 有效闭区间内。 */
export function clampPage(nextPage: number, totalPages: number): number {
  const safeTotalPages = Math.max(1, totalPages);
  return Math.max(1, Math.min(safeTotalPages, Math.floor(nextPage)));
}
