import { AlertCircle, PanelLeftOpen } from 'lucide-react';
import { EmptyDiagnosticPanel, isPlainLeftClick } from '../../ui';
import type { RunDetailProps } from './contracts';
import { RunSidebar } from './run-sidebar';
import { RunSummaryHeader } from './run-summary-header';
import { StageMatrix } from './stage-matrix';

/**
 * `/runs/:id` 与 `/runs/:id/attempts/:attemptId` 运行详情主视图（Issue #34 方案 B 布局）：
 * - 左侧 264px 可折叠运行目录窄栏（桌面端支持收起/展开，`< 1024px` 收起为顶栏抽屉开关）
 * - 右侧工作区：顶部通栏运行摘要头 + 上方精密轮次 × 阶段状态矩阵 + 下方尝试检验器工作台
 * - 严禁直接导入 `attempt-inspector` 特性切片
 */
export function RunDetailView({
  viewModel,
  callbacks,
  onNavigate,
  inspectorSlot,
}: RunDetailProps) {
  const { diagnostic } = viewModel;

  function renderInvalidQueryBanner() {
    if (viewModel.invalidQuery === null) return null;
    return (
      <div
        role="alert"
        data-testid="detail-invalid-query-banner"
        className="flex flex-wrap items-center justify-between gap-3 rounded-cell border border-danger-alert-border border-l-[3px] border-l-danger-solid bg-danger-pill-bg px-3.5 py-2.5 text-table text-danger-text"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0 space-y-0.5">
            <p className="font-semibold">
              查询参数无效（400），运行目录已暂停加载
            </p>
            {viewModel.invalidQuery.issues.length > 0 ? (
              <p className="text-meta break-words">
                {viewModel.invalidQuery.issues.join('；')}
              </p>
            ) : null}
          </div>
        </div>
        <a
          href={viewModel.invalidQuery.resetHref}
          onClick={(event) => {
            if (!isPlainLeftClick(event)) return;
            event.preventDefault();
            callbacks.onResetInvalidQuery();
          }}
          className="inline-flex shrink-0 items-center rounded-sm border border-danger-alert-border bg-surface px-2.5 py-1 text-meta font-semibold text-ink-primary transition-colors hover:bg-surface-hover-strong"
        >
          重置为首页
        </a>
      </div>
    );
  }

  function renderUtilityStrip() {
    if (viewModel.sidebar.desktopOpen && !viewModel.refreshing) {
      return null;
    }
    return (
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle px-[22px] py-2">
        {!viewModel.sidebar.desktopOpen ? (
          <button
            type="button"
            aria-label="展开运行目录"
            aria-expanded={false}
            onClick={callbacks.onToggleDesktopSidebar}
            className="hidden items-center gap-1.5 rounded-sm border border-border-default bg-surface px-2.5 py-1 text-meta font-semibold text-ink-secondary transition-colors hover:bg-surface-hover-strong hover:text-ink-primary lg:inline-flex cursor-pointer"
          >
            <PanelLeftOpen
              aria-hidden="true"
              className="h-3.5 w-3.5 text-accent"
            />
            <span>展开运行目录</span>
          </button>
        ) : (
          <span />
        )}
        {viewModel.refreshing ? (
          <span className="text-meta font-medium text-info-text">
            正在刷新...
          </span>
        ) : null}
      </div>
    );
  }

  function renderMainContent() {
    switch (diagnostic.kind) {
      case 'loading':
        return (
          <div className="space-y-4 px-[22px] py-4">
            {renderInvalidQueryBanner()}
            <div
              role="status"
              aria-label="正在加载运行详情"
              className="space-y-4"
            >
              <div className="h-24 animate-pulse rounded-lg border border-border-default bg-surface" />
              <div className="h-48 animate-pulse rounded-lg border border-border-default bg-surface" />
            </div>
          </div>
        );

      case 'not-found':
        return (
          <div className="space-y-4 px-[22px] py-4">
            {renderInvalidQueryBanner()}
            <EmptyDiagnosticPanel
              kind="not-found"
              code="404"
              title="运行记录不存在"
              description={diagnostic.message}
              actions={[
                {
                  kind: 'link',
                  label: '返回运行列表',
                  href: viewModel.sidebar.backToIndexHref,
                  onClick: (event) => {
                    if (onNavigate === undefined || !isPlainLeftClick(event)) {
                      return;
                    }
                    event.preventDefault();
                    onNavigate(viewModel.sidebar.backToIndexHref);
                  },
                  variant: 'primary',
                },
              ]}
            />
          </div>
        );

      case 'history-unavailable':
        return (
          <div className="space-y-4 px-[22px] py-4">
            {renderInvalidQueryBanner()}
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
          </div>
        );

      case 'error':
        return (
          <div className="space-y-4 px-[22px] py-4">
            {renderInvalidQueryBanner()}
            <EmptyDiagnosticPanel
              kind="error"
              code={diagnostic.code}
              description={diagnostic.message}
              actions={[
                {
                  kind: 'button',
                  label: '重新加载',
                  onClick: callbacks.onRefresh,
                  variant: 'primary',
                },
              ]}
            />
          </div>
        );

      case 'ready':
        return (
          <>
            {viewModel.header !== null ? (
              <RunSummaryHeader
                header={viewModel.header}
                onSelectExecutionFilter={callbacks.onSelectExecutionFilter}
              />
            ) : null}

            <div className="space-y-4 px-[22px] pt-4 pb-6">
              {renderInvalidQueryBanner()}

              {viewModel.matrix !== null ? (
                <StageMatrix
                  matrix={viewModel.matrix}
                  onSelectAttempt={callbacks.onSelectAttempt}
                  onToggleCollapsed={callbacks.onToggleMatrixCollapsed}
                />
              ) : null}

              {inspectorSlot !== undefined ? (
                <div className="min-w-0">{inspectorSlot}</div>
              ) : null}
            </div>
          </>
        );

      default: {
        const _exhaustive: never = diagnostic;
        return _exhaustive;
      }
    }
  }

  return (
    <div className="flex min-h-[calc(100vh-3rem)] w-full bg-canvas">
      <RunSidebar
        sidebar={viewModel.sidebar}
        onSearchChange={callbacks.onSidebarSearchChange}
        onPageChange={callbacks.onSidebarPageChange}
        onToggleDesktop={callbacks.onToggleDesktopSidebar}
        onCloseMobile={callbacks.onCloseMobileSidebar}
        onNavigate={onNavigate}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {renderUtilityStrip()}
        {renderMainContent()}
      </div>
    </div>
  );
}
