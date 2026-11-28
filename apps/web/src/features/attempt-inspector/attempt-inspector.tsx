import { Loader2 } from 'lucide-react';
import { EmptyDiagnosticPanel } from '../../ui';
import { CommandLogsTabView } from './command-logs-tab';
import type {
  AttemptInspectorCallbacks,
  AttemptInspectorProps,
  AttemptInspectorViewModel,
} from './contracts';
import { EventsTabView } from './events-tab';
import {
  InspectorHeader,
  MatrixCollapseToggle,
  PinnedErrorBanner,
} from './inspector-header';
import {
  getInspectorPanelElementId,
  getInspectorTabElementId,
  InspectorTabs,
} from './inspector-tabs';
import { ModelTabView } from './model-tab';
import { OutputTabView } from './output-tab';
import { RawJsonTabView } from './raw-json-tab';

function renderActiveTabPanel(
  viewModel: Extract<AttemptInspectorViewModel, { readonly state: 'ready' }>,
  callbacks: AttemptInspectorCallbacks,
) {
  switch (viewModel.activeTab) {
    case 'output':
      return (
        <OutputTabView
          viewModel={viewModel.output}
          callbacks={callbacks.output}
          onSelectTab={callbacks.onSelectTab}
        />
      );
    case 'events':
      return (
        <EventsTabView
          viewModel={viewModel.events}
          callbacks={callbacks.events}
        />
      );
    case 'model':
      return (
        <ModelTabView viewModel={viewModel.model} callbacks={callbacks.model} />
      );
    case 'logs':
      return (
        <CommandLogsTabView
          viewModel={viewModel.logs}
          callbacks={callbacks.logs}
        />
      );
    case 'json':
      return (
        <RawJsonTabView viewModel={viewModel.json} callbacks={callbacks.json} />
      );
    default: {
      const _exhaustive: never = viewModel.activeTab;
      return _exhaustive;
    }
  }
}

/**
 * 阶段尝试检验器主容器（纯展示 Props-driven）：
 * - 覆盖 loading / not-found (404) / error / ready 四种视图态
 * - 内嵌于方案 B 状态矩阵下方，支持一键收起/展开矩阵
 */
export function AttemptInspector({
  viewModel,
  callbacks,
}: AttemptInspectorProps) {
  if (viewModel.state === 'loading') {
    return (
      <section
        data-testid="attempt-inspector"
        aria-label="阶段尝试检验器"
        className="overflow-x-clip rounded-lg border border-border-default bg-surface"
      >
        <div className="flex items-center justify-between rounded-t-lg border-b border-border-muted bg-surface-muted px-[18px] py-2.5">
          <div className="flex items-center gap-2 text-table text-ink-secondary">
            <Loader2
              aria-hidden="true"
              className="h-4 w-4 animate-spin text-accent"
            />
            <span>正在加载阶段尝试详情…</span>
          </div>
          <MatrixCollapseToggle
            collapsed={viewModel.matrixCollapsed}
            onToggle={callbacks.onToggleMatrixCollapsed}
          />
        </div>
        <div className="space-y-3 rounded-b-lg p-[18px]">
          <div className="h-5 w-1/3 rounded-xs bg-surface-inset" />
          <div className="h-24 w-full rounded-sm bg-surface-inset" />
        </div>
      </section>
    );
  }

  if (viewModel.state === 'not-found') {
    return (
      <section
        data-testid="attempt-inspector"
        aria-label="阶段尝试检验器"
        className="overflow-x-clip rounded-lg border border-border-default bg-surface"
      >
        <div className="flex items-center justify-between rounded-t-lg border-b border-border-muted bg-surface-muted px-[18px] py-2.5">
          <span className="text-table font-bold text-ink-primary">
            阶段尝试检验器
          </span>
          <MatrixCollapseToggle
            collapsed={viewModel.matrixCollapsed}
            onToggle={callbacks.onToggleMatrixCollapsed}
          />
        </div>
        <div className="rounded-b-lg p-[18px]">
          <EmptyDiagnosticPanel
            kind="not-found"
            code="404"
            title="阶段尝试不存在"
            description={viewModel.message}
            actions={
              viewModel.canResetToDefault
                ? [
                    {
                      kind: 'button',
                      label: '回到默认尝试',
                      variant: 'primary',
                      onClick: callbacks.onResetToDefaultAttempt,
                    },
                  ]
                : []
            }
          />
        </div>
      </section>
    );
  }

  if (viewModel.state === 'error') {
    return (
      <section
        data-testid="attempt-inspector"
        aria-label="阶段尝试检验器"
        className="overflow-x-clip rounded-lg border border-border-default bg-surface"
      >
        <div className="flex items-center justify-between rounded-t-lg border-b border-border-muted bg-surface-muted px-[18px] py-2.5">
          <span className="text-table font-bold text-ink-primary">
            阶段尝试检验器
          </span>
          <MatrixCollapseToggle
            collapsed={viewModel.matrixCollapsed}
            onToggle={callbacks.onToggleMatrixCollapsed}
          />
        </div>
        <div className="rounded-b-lg p-[18px]">
          <EmptyDiagnosticPanel
            kind="error"
            code={viewModel.errorCode}
            title="阶段尝试加载失败"
            description={viewModel.message}
            actions={[
              {
                kind: 'button',
                label: '重试',
                variant: 'primary',
                onClick: callbacks.onRetry,
              },
            ]}
          />
        </div>
      </section>
    );
  }

  return (
    <section
      data-testid="attempt-inspector"
      aria-label="阶段尝试检验器"
      className="overflow-x-clip rounded-lg border border-border-default bg-surface"
    >
      <div
        data-testid="inspector-sticky-header"
        className="sticky top-12 z-20 rounded-t-lg bg-surface"
      >
        <InspectorHeader
          header={viewModel.header}
          matrixCollapsed={viewModel.matrixCollapsed}
          refreshing={viewModel.refreshing}
          onToggleMatrixCollapsed={callbacks.onToggleMatrixCollapsed}
          onSelectAttempt={callbacks.onSelectAttempt}
        />

        {viewModel.errorBanner !== null ? (
          <PinnedErrorBanner banner={viewModel.errorBanner} />
        ) : null}

        <InspectorTabs
          tabs={viewModel.tabs}
          onSelectTab={callbacks.onSelectTab}
        />
      </div>

      <div
        role="tabpanel"
        id={getInspectorPanelElementId(viewModel.activeTab)}
        aria-labelledby={getInspectorTabElementId(viewModel.activeTab)}
        className="rounded-b-lg p-[18px]"
      >
        {renderActiveTabPanel(viewModel, callbacks)}
      </div>
    </section>
  );
}
