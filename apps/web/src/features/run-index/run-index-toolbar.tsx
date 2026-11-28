import { Filter, RotateCcw, Search } from 'lucide-react';
import type { AcceptanceStatus, RunStatus } from '../../api';
import type { PageSize } from '../../router';
import type {
  RunIndexFilterOption,
  RunIndexFiltersViewModel,
  RunIndexScopeViewModel,
} from './contracts';

export interface RunIndexToolbarProps {
  readonly filters: RunIndexFiltersViewModel;
  readonly scope: RunIndexScopeViewModel;
  readonly pageSize: PageSize;
  readonly refreshing: boolean;
  readonly onStatusFilterChange: (status: RunStatus | null) => void;
  readonly onAcceptanceFilterChange: (
    acceptance: AcceptanceStatus | null,
  ) => void;
  readonly onWorkflowFilterChange: (workflow: string | null) => void;
  readonly onSearchQueryChange: (q: string) => void;
  readonly onSwitchToPageSize100: () => void;
  readonly onResetFilters: () => void;
}

function parseFilterOption<T extends string>(
  value: string,
  options: readonly RunIndexFilterOption<T>[],
): T | null {
  return options.find((option) => option.value === value)?.value ?? null;
}

/**
 * 运行列表页客户端快捷筛选栏：
 * - 状态、实现验收、工作流下拉筛选与关键词搜索（仅筛选当前已加载页）
 * - 作用范围计数条、一键切至 100 条/页与重置筛选
 */
export function RunIndexToolbar({
  filters,
  scope,
  pageSize,
  refreshing,
  onStatusFilterChange,
  onAcceptanceFilterChange,
  onWorkflowFilterChange,
  onSearchQueryChange,
  onSwitchToPageSize100,
  onResetFilters,
}: RunIndexToolbarProps) {
  return (
    <section
      aria-label="运行快捷筛选"
      className="overflow-hidden rounded-lg border border-border-default bg-surface"
    >
      <div className="flex flex-wrap items-center gap-2 p-3">
        <div className="relative min-w-52 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
          />
          <input
            type="search"
            value={filters.q}
            aria-label="在当前页搜索运行"
            placeholder="搜索运行 ID、需求摘要、工作区路径或错误..."
            onChange={(event) => {
              onSearchQueryChange(event.target.value);
            }}
            className="h-8 w-full rounded-sm border border-border-default bg-surface-muted pr-2.5 pl-8 text-table text-ink-primary placeholder:text-ink-muted focus:border-accent focus:bg-surface focus:outline-none"
          />
        </div>

        <select
          aria-label="按执行状态筛选"
          value={filters.status ?? ''}
          onChange={(event) => {
            onStatusFilterChange(
              parseFilterOption(event.target.value, filters.statusOptions),
            );
          }}
          className="h-8 rounded-sm border border-border-default bg-surface px-2.5 text-table text-ink-primary focus:border-accent focus:outline-none"
        >
          <option value="">全部状态</option>
          {filters.statusOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>

        <select
          aria-label="按实现验收筛选"
          value={filters.acceptance ?? ''}
          onChange={(event) => {
            onAcceptanceFilterChange(
              parseFilterOption(event.target.value, filters.acceptanceOptions),
            );
          }}
          className="h-8 rounded-sm border border-border-default bg-surface px-2.5 text-table text-ink-primary focus:border-accent focus:outline-none"
        >
          <option value="">全部验收</option>
          {filters.acceptanceOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>

        <select
          aria-label="按工作流筛选"
          value={filters.workflow ?? ''}
          onChange={(event) => {
            const next = event.target.value;
            onWorkflowFilterChange(next.length > 0 ? next : null);
          }}
          className="h-8 rounded-sm border border-border-default bg-surface px-2.5 text-table text-ink-primary focus:border-accent focus:outline-none"
        >
          <option value="">全部工作流</option>
          {filters.workflowOptions.map((wf) => (
            <option key={wf} value={wf}>
              {wf}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-muted bg-surface-muted px-3.5 py-2 text-meta text-ink-secondary">
        <div className="flex flex-wrap items-center gap-2">
          <Filter aria-hidden="true" className="h-3.5 w-3.5 text-ink-muted" />
          <span className="tabular-nums">{scope.summaryText}</span>
          {refreshing ? (
            <span className="text-info-text">正在刷新...</span>
          ) : null}
        </div>

        {scope.hasActiveClientFilters ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {pageSize !== 100 ? (
              <button
                type="button"
                onClick={onSwitchToPageSize100}
                className="inline-flex items-center rounded-sm border border-accent-border bg-accent-soft px-2 py-0.5 text-meta font-medium text-accent transition-colors hover:bg-surface-hover cursor-pointer"
              >
                切至 100 条/页
              </button>
            ) : null}
            <button
              type="button"
              onClick={onResetFilters}
              className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2 py-0.5 text-meta font-medium text-ink-primary transition-colors hover:bg-surface-hover cursor-pointer"
            >
              <RotateCcw aria-hidden="true" className="h-3 w-3" />
              <span>重置筛选</span>
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
