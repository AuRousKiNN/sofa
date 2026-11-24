import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PageSize } from '../../router';
import { cn } from '../../ui';
import type { RunIndexPaginationViewModel } from './contracts';

export interface RunIndexPaginationProps {
  readonly pagination: RunIndexPaginationViewModel;
  readonly onPageChange: (page: number) => void;
  readonly onPageSizeChange: (pageSize: PageSize) => void;
}

const PAGE_SIZE_OPTIONS: readonly PageSize[] = [10, 25, 50, 100];

function parsePageSize(value: string): PageSize | null {
  switch (value) {
    case '10':
      return 10;
    case '25':
      return 25;
    case '50':
      return 50;
    case '100':
      return 100;
    default:
      return null;
  }
}

/**
 * 运行列表服务端分页条：
 * - 支持每页条数选择（10 / 25 / 50 / 100）与上下页切换
 */
export function RunIndexPagination({
  pagination,
  onPageChange,
  onPageSizeChange,
}: RunIndexPaginationProps) {
  return (
    <nav
      aria-label="运行列表分页"
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border-subtle bg-surface px-3 py-2 text-table text-ink-secondary"
    >
      <div className="flex items-center gap-2 tabular-nums">
        <span>
          共{' '}
          <strong className="font-semibold text-ink-primary">
            {pagination.total}
          </strong>{' '}
          条运行
        </span>
        <span aria-hidden="true" className="text-border-default">
          |
        </span>
        <span>
          第{' '}
          <strong className="font-semibold text-ink-primary">
            {pagination.page}
          </strong>{' '}
          / {Math.max(1, pagination.totalPages)} 页
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5 text-meta text-ink-muted">
          <span>每页</span>
          <select
            aria-label="每页条数"
            value={String(pagination.pageSize)}
            onChange={(event) => {
              const nextSize = parsePageSize(event.target.value);
              if (nextSize !== null) {
                onPageSizeChange(nextSize);
              }
            }}
            className="h-7 rounded-sm border border-border-default bg-surface px-2 text-table text-ink-primary tabular-nums focus:border-accent focus:outline-none"
          >
            {PAGE_SIZE_OPTIONS.map((size) => (
              <option key={size} value={String(size)}>
                {size} 条
              </option>
            ))}
          </select>
        </label>

        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            aria-label="上一页"
            disabled={!pagination.canPrevPage}
            onClick={() => {
              onPageChange(pagination.page - 1);
            }}
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-sm border px-2 text-table font-medium transition-colors',
              pagination.canPrevPage
                ? 'border-border-default bg-surface text-ink-primary hover:bg-surface-hover cursor-pointer'
                : 'border-border-subtle bg-surface-subtle text-ink-muted cursor-not-allowed',
            )}
          >
            <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
            <span>上一页</span>
          </button>

          <button
            type="button"
            aria-label="下一页"
            disabled={!pagination.canNextPage}
            onClick={() => {
              onPageChange(pagination.page + 1);
            }}
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-sm border px-2 text-table font-medium transition-colors',
              pagination.canNextPage
                ? 'border-border-default bg-surface text-ink-primary hover:bg-surface-hover cursor-pointer'
                : 'border-border-subtle bg-surface-subtle text-ink-muted cursor-not-allowed',
            )}
          >
            <span>下一页</span>
            <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </nav>
  );
}
