import { Pause, Play, RefreshCw } from 'lucide-react';
import type { PollingStatus } from '../../state';
import { cn } from '../../ui';
import type { PollingPillViewModel } from './contracts';

export interface PollingPillProps {
  readonly polling: PollingPillViewModel;
  readonly onRefresh: () => void;
  readonly onTogglePaused: () => void;
}

function getPollingDotClass(status: PollingStatus, hidden: boolean): string {
  if (hidden) {
    return 'bg-neutral-solid';
  }
  switch (status) {
    case 'live':
      return 'bg-info-solid animate-pulse';
    case 'idle':
      return 'bg-success-solid';
    case 'paused':
      return 'bg-warning-solid';
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

/**
 * 顶栏右侧轮询状态胶囊：
 * - 展示轮询状态、当前频率与上次更新时间
 * - 提供手动即时刷新与暂停/恢复自动轮询操作
 */
export function PollingPill({
  polling,
  onRefresh,
  onTogglePaused,
}: PollingPillProps) {
  return (
    <div
      data-polling-status={polling.status}
      className="inline-flex h-8 items-center gap-1.5 rounded-pill border border-border-default bg-surface-subtle px-2.5 text-meta text-ink-secondary"
    >
      <span
        aria-hidden="true"
        className={cn(
          'inline-block h-2 w-2 shrink-0 rounded-pill',
          getPollingDotClass(polling.status, polling.hidden),
        )}
      />
      <span className="font-medium text-ink-primary whitespace-nowrap">
        {polling.statusLabel}
      </span>
      <span className="hidden text-ink-muted tabular-nums sm:inline">
        {polling.intervalLabel}
      </span>
      <span
        aria-hidden="true"
        className="hidden h-3 w-px bg-border-default md:inline-block"
      />
      <span
        title="上次更新时间"
        className="hidden font-mono text-ink-muted tabular-nums md:inline"
      >
        {polling.lastUpdatedLabel}
      </span>

      <div className="ml-0.5 flex items-center gap-0.5 border-l border-border-subtle pl-1.5">
        <button
          type="button"
          aria-label="立即刷新"
          title="立即刷新"
          onClick={onRefresh}
          className="inline-flex h-6 w-6 items-center justify-center rounded-pill text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
        >
          <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label={polling.paused ? '恢复自动轮询' : '暂停自动轮询'}
          aria-pressed={polling.paused}
          title={polling.paused ? '恢复自动轮询' : '暂停自动轮询'}
          onClick={onTogglePaused}
          className={cn(
            'inline-flex h-6 w-6 items-center justify-center rounded-pill transition-colors cursor-pointer',
            polling.paused
              ? 'bg-warning-bg text-warning-text hover:bg-surface-hover'
              : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
          )}
        >
          {polling.paused ? (
            <Play aria-hidden="true" className="h-3.5 w-3.5" />
          ) : (
            <Pause aria-hidden="true" className="h-3.5 w-3.5" />
          )}
        </button>
      </div>
    </div>
  );
}
