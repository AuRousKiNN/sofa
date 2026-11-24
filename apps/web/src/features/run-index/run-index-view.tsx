import type { MouseEvent } from 'react';
import { EmptyDiagnosticPanel } from '../../ui';
import type { DiagnosticAction } from '../../ui';
import type { RunIndexProps } from './contracts';
import { RunIndexPagination } from './run-index-pagination';
import { RunIndexTable } from './run-index-table';
import { RunIndexToolbar } from './run-index-toolbar';

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/**
 * `/` 运行列表页纯展示主视图：
 * - 全宽展示客户端快捷筛选栏、高密度运行表格与服务端分页条
 * - 完整覆盖分级空态与诊断态
 */
export function RunIndexView({ viewModel, callbacks }: RunIndexProps) {
  const { diagnostic } = viewModel;

  function makeLinkHandler(
    callback: () => void,
  ): (event: MouseEvent<HTMLAnchorElement>) => void {
    return (event) => {
      if (!isPlainLeftClick(event)) return;
      event.preventDefault();
      callback();
    };
  }

  function renderContent() {
    switch (diagnostic.kind) {
      case 'loading':
        return (
          <div
            role="status"
            aria-label="正在加载运行列表"
            className="space-y-2 rounded-md border border-border-subtle bg-surface p-4"
          >
            <div className="h-4 w-48 animate-pulse rounded-xs bg-surface-inset" />
            <div className="h-10 w-full animate-pulse rounded-xs bg-surface-inset" />
            <div className="h-10 w-full animate-pulse rounded-xs bg-surface-inset" />
            <div className="h-10 w-full animate-pulse rounded-xs bg-surface-inset" />
          </div>
        );

      case 'invalid-query':
        return (
          <EmptyDiagnosticPanel
            kind="invalid-query"
            code="400"
            details={diagnostic.issues}
            actions={[
              {
                kind: 'link',
                label: '重置为首页',
                href: diagnostic.resetHref,
                onClick: makeLinkHandler(callbacks.onResetInvalidQuery),
                variant: 'primary',
              },
            ]}
          />
        );

      case 'history-unavailable':
        return (
          <EmptyDiagnosticPanel
            kind="history-unavailable"
            code="503"
            description={diagnostic.message}
            actions={[
              {
                kind: 'button',
                label: '立即重试',
                onClick: callbacks.onRefresh,
                variant: 'secondary',
              },
            ]}
          />
        );

      case 'error': {
        const actions: DiagnosticAction[] = diagnostic.isBadRequest
          ? [
              {
                kind: 'link',
                label: '重置为首页',
                href: diagnostic.resetHref,
                onClick: makeLinkHandler(callbacks.onResetInvalidQuery),
                variant: 'primary',
              },
              {
                kind: 'button',
                label: '重新加载',
                onClick: callbacks.onRefresh,
                variant: 'secondary',
              },
            ]
          : [
              {
                kind: 'button',
                label: '重新加载',
                onClick: callbacks.onRefresh,
                variant: 'primary',
              },
            ];

        return (
          <EmptyDiagnosticPanel
            kind="error"
            code={diagnostic.code}
            description={diagnostic.message}
            actions={actions}
          />
        );
      }

      case 'empty-db':
        return (
          <EmptyDiagnosticPanel
            kind="empty-db"
            actions={[
              {
                kind: 'button',
                label: '刷新检查',
                onClick: callbacks.onRefresh,
                variant: 'secondary',
              },
            ]}
          />
        );

      case 'empty-scope':
        return (
          <EmptyDiagnosticPanel
            kind="empty-scope"
            actions={[
              {
                kind: 'link',
                label: '清除项目与工作区范围',
                href: diagnostic.clearScopeHref,
                onClick: makeLinkHandler(callbacks.onClearScope),
                variant: 'primary',
              },
            ]}
          />
        );

      case 'empty-page':
        return (
          <EmptyDiagnosticPanel
            kind="empty-page"
            description={`当前请求第 ${diagnostic.page} 页，但共仅有 ${diagnostic.totalPages} 页（总计 ${diagnostic.total} 条运行）。`}
            actions={[
              {
                kind: 'link',
                label: '返回第 1 页',
                href: diagnostic.resetPageHref,
                onClick: makeLinkHandler(callbacks.onResetToFirstPage),
                variant: 'primary',
              },
            ]}
          />
        );

      case 'empty-filter': {
        const actions: DiagnosticAction[] = [
          {
            kind: 'button',
            label: '重置筛选',
            onClick: callbacks.onResetFilters,
            variant: 'primary',
          },
          ...(viewModel.pagination.pageSize !== 100
            ? ([
                {
                  kind: 'button',
                  label: '切至 100 条/页',
                  onClick: callbacks.onSwitchToPageSize100,
                  variant: 'secondary',
                },
              ] as const)
            : []),
        ];

        return (
          <>
            <EmptyDiagnosticPanel
              kind="empty-filter"
              description={`当前页已加载 ${viewModel.scope.pageCount} 条运行，均不满足快捷筛选条件（总计 ${viewModel.scope.totalCount} 条）。`}
              actions={actions}
            />
            <RunIndexPagination
              pagination={viewModel.pagination}
              onPageChange={callbacks.onPageChange}
              onPageSizeChange={callbacks.onPageSizeChange}
            />
          </>
        );
      }

      case 'ready':
        return (
          <>
            <RunIndexTable rows={viewModel.rows} />
            <RunIndexPagination
              pagination={viewModel.pagination}
              onPageChange={callbacks.onPageChange}
              onPageSizeChange={callbacks.onPageSizeChange}
            />
          </>
        );

      default: {
        const _exhaustive: never = diagnostic;
        return _exhaustive;
      }
    }
  }

  const showToolbar =
    diagnostic.kind === 'ready' ||
    diagnostic.kind === 'empty-filter' ||
    diagnostic.kind === 'loading';

  return (
    <div className="mx-auto w-full max-w-[1600px] space-y-3 px-4 py-4">
      {showToolbar ? (
        <RunIndexToolbar
          filters={viewModel.filters}
          scope={viewModel.scope}
          pageSize={viewModel.pagination.pageSize}
          refreshing={viewModel.refreshing}
          onStatusFilterChange={callbacks.onStatusFilterChange}
          onAcceptanceFilterChange={callbacks.onAcceptanceFilterChange}
          onWorkflowFilterChange={callbacks.onWorkflowFilterChange}
          onSearchQueryChange={callbacks.onSearchQueryChange}
          onSwitchToPageSize100={callbacks.onSwitchToPageSize100}
          onResetFilters={callbacks.onResetFilters}
        />
      ) : null}

      {renderContent()}
    </div>
  );
}
