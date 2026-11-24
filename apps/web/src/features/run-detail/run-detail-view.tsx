import { PanelLeft, PanelLeftOpen } from 'lucide-react';
import { EmptyDiagnosticPanel, isPlainLeftClick } from '../../ui';
import type { RunDetailProps } from './contracts';
import { RunSidebar } from './run-sidebar';
import { RunSummaryHeader } from './run-summary-header';
import { StageMatrix } from './stage-matrix';

/**
 * `/runs/:id` 与 `/runs/:id/attempts/:attemptId` 运行详情主视图：
 * - 左侧可折叠运行目录窄栏（桌面端支持收起/展开，`< 1024px` 收起为顶栏抽屉开关）
 * - 右侧工作区：运行摘要头 + 方案 B 轮次 × 阶段状态矩阵 + 下方预留 `inspectorSlot` 插槽
 * - 严禁直接导入 `attempt-inspector` 特性切片
 */
export function RunDetailView({
  viewModel,
  callbacks,
  onNavigate,
  inspectorSlot,
}: RunDetailProps) {
  const { diagnostic } = viewModel;

  function renderMainContent() {
    switch (diagnostic.kind) {
      case 'loading':
        return (
          <div
            role="status"
            aria-label="正在加载运行详情"
            className="space-y-3"
          >
            <div className="h-28 animate-pulse rounded-md border border-border-subtle bg-surface" />
            <div className="h-44 animate-pulse rounded-md border border-border-subtle bg-surface" />
          </div>
        );

      case 'not-found':
        return (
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

      case 'error':
        return (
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
        );

      case 'ready':
        return (
          <div className="space-y-3">
            {viewModel.header !== null ? (
              <RunSummaryHeader header={viewModel.header} />
            ) : null}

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
        );

      default: {
        const _exhaustive: never = diagnostic;
        return _exhaustive;
      }
    }
  }

  return (
    <div className="flex min-h-[calc(100vh-3rem)] w-full">
      <RunSidebar
        sidebar={viewModel.sidebar}
        onSearchChange={callbacks.onSidebarSearchChange}
        onPageChange={callbacks.onSidebarPageChange}
        onClose={callbacks.onCloseSidebar}
        onToggle={callbacks.onToggleSidebar}
        onNavigate={onNavigate}
      />

      <div className="min-w-0 flex-1 px-4 py-4">
        <div className="mx-auto max-w-[1440px] space-y-3">
          {/* Narrow screen (< 1024px) drawer trigger bar */}
          <div className="flex items-center justify-between gap-2 lg:hidden">
            <button
              type="button"
              aria-label="打开运行目录"
              aria-expanded={viewModel.sidebar.open}
              onClick={callbacks.onToggleSidebar}
              className="inline-flex items-center gap-1.5 rounded-sm border border-border-default bg-surface px-2.5 py-1.5 text-table font-medium text-ink-primary transition-colors hover:bg-surface-hover cursor-pointer"
            >
              <PanelLeft aria-hidden="true" className="h-4 w-4 text-accent" />
              <span>运行目录</span>
            </button>
            {viewModel.refreshing ? (
              <span className="text-meta text-info-text">正在刷新...</span>
            ) : null}
          </div>

          {/* Desktop (>= 1024px) expand trigger when sidebar is collapsed */}
          {!viewModel.sidebar.open ? (
            <div className="hidden items-center justify-between gap-2 lg:flex">
              <button
                type="button"
                aria-label="展开运行目录"
                aria-expanded={false}
                onClick={callbacks.onToggleSidebar}
                className="inline-flex items-center gap-1.5 rounded-sm border border-border-default bg-surface px-2.5 py-1 text-table font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
              >
                <PanelLeftOpen
                  aria-hidden="true"
                  className="h-4 w-4 text-accent"
                />
                <span>展开运行目录</span>
              </button>
              {viewModel.refreshing ? (
                <span className="text-meta text-info-text">正在刷新...</span>
              ) : null}
            </div>
          ) : null}

          {renderMainContent()}
        </div>
      </div>
    </div>
  );
}
