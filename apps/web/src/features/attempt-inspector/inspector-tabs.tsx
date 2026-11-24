import { cn } from '../../ui';
import type { InspectorTabDescriptor, InspectorTabId } from './contracts';

export function getInspectorTabElementId(tabId: InspectorTabId): string {
  return `inspector-tab-${tabId}`;
}

export function getInspectorPanelElementId(tabId: InspectorTabId): string {
  return `inspector-panel-${tabId}`;
}

export interface InspectorTabsProps {
  readonly tabs: readonly InspectorTabDescriptor[];
  readonly onSelectTab: (tab: InspectorTabId) => void;
}

/**
 * 水平粘性 Tab 导航：
 * - 五个语义 role="tab" 标签页（产出与证据、事件流、模型与提示词、命令日志、原始 JSON）
 * - 展示计数/失败徽章并在无数据时弱化禁用
 */
export function InspectorTabs({ tabs, onSelectTab }: InspectorTabsProps) {
  return (
    <div
      role="tablist"
      aria-label="阶段尝试检验器视图切换"
      className="sticky top-0 z-10 flex items-center gap-1 overflow-x-auto border-b border-border-subtle bg-surface-subtle px-4"
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          id={getInspectorTabElementId(tab.id)}
          type="button"
          role="tab"
          aria-selected={tab.active}
          aria-controls={getInspectorPanelElementId(tab.id)}
          disabled={tab.disabled}
          onClick={() => {
            if (!tab.disabled) {
              onSelectTab(tab.id);
            }
          }}
          className={cn(
            'relative inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-table font-medium transition-colors whitespace-nowrap select-none',
            tab.active
              ? 'border-accent text-accent'
              : 'border-transparent text-ink-secondary hover:text-ink-primary',
            tab.disabled
              ? 'cursor-not-allowed text-ink-muted opacity-55 hover:text-ink-muted'
              : 'cursor-pointer',
          )}
        >
          <span>{tab.label}</span>
          {tab.count !== null ? (
            <span
              className={cn(
                'inline-flex min-w-[1.25rem] items-center justify-center rounded-pill px-1.5 py-0 text-micro font-medium tabular-nums',
                tab.hasFailure
                  ? 'border border-danger-border bg-danger-bg text-danger-text'
                  : tab.active
                    ? 'border border-accent-border bg-accent-soft text-accent'
                    : 'border border-border-subtle bg-surface-inset text-ink-secondary',
              )}
            >
              {tab.count}
            </span>
          ) : tab.hasFailure ? (
            <span
              aria-label="包含失败项"
              className="inline-block h-2 w-2 rounded-pill bg-danger-solid"
            />
          ) : null}
        </button>
      ))}
    </div>
  );
}
