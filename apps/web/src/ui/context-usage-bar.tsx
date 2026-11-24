import {
  EXPLICIT_UNKNOWN,
  formatTokens,
  type ContextThreshold,
  type ContextWindowStats,
} from '../domain';
import { cn } from './cn';

export interface ContextUsageBarProps {
  readonly stats: ContextWindowStats;
  readonly compact?: boolean;
  readonly className?: string;
}

function getBarColorClass(threshold: ContextThreshold | null): string {
  switch (threshold) {
    case 'normal':
      return 'bg-accent';
    case 'warning':
      return 'bg-warning-solid';
    case 'danger':
      return 'bg-danger-solid';
    case null:
      return 'bg-neutral-solid';
    default: {
      const _exhaustive: never = threshold;
      return _exhaustive;
    }
  }
}

function getPctTextClass(threshold: ContextThreshold | null): string {
  switch (threshold) {
    case 'normal':
      return 'text-accent';
    case 'warning':
      return 'text-warning-text';
    case 'danger':
      return 'text-danger-text';
    case null:
      return 'text-ink-muted';
    default: {
      const _exhaustive: never = threshold;
      return _exhaustive;
    }
  }
}

/**
 * 上下文窗口占比进度条：
 * - 三段阈值着色（<75% 深青、75%–89% 琥珀、>=90% 红色）
 * - 缺失数据时显式展示「未知」，绝不伪造为 0%
 */
export function ContextUsageBar({
  stats,
  compact = false,
  className,
}: ContextUsageBarProps) {
  const { lastTokens, contextWindow, contextPct, threshold } = stats;
  const pct =
    contextPct === null ? null : Math.max(0, Math.min(100, contextPct));
  const detailText =
    lastTokens !== null && contextWindow !== null
      ? `${formatTokens(lastTokens)} / ${formatTokens(contextWindow)}`
      : null;

  return (
    <div
      data-context-threshold={threshold ?? 'unknown'}
      title={detailText ?? EXPLICIT_UNKNOWN}
      className={cn(
        'inline-flex items-center gap-2',
        compact ? 'min-w-[6.5rem]' : 'min-w-[9rem]',
        className,
      )}
    >
      <div
        role="progressbar"
        aria-label="上下文窗口占用率"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        className={cn(
          'relative flex-1 overflow-hidden rounded-pill bg-surface-inset border border-border-subtle',
          compact ? 'h-1.5' : 'h-2',
        )}
      >
        {pct !== null ? (
          <div
            className={cn(
              'h-full rounded-pill transition-[width]',
              getBarColorClass(threshold),
            )}
            style={{ width: `${pct}%` }}
          />
        ) : null}
      </div>
      <span
        className={cn(
          'shrink-0 font-mono text-meta font-medium tabular-nums',
          getPctTextClass(threshold),
        )}
      >
        {pct !== null ? `${pct}%` : EXPLICIT_UNKNOWN}
      </span>
    </div>
  );
}
