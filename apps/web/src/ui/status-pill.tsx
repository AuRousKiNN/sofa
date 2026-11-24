import {
  getStatusPresentation,
  type DomainStatus,
  type SemanticTone,
  type StatusPresentation,
} from '../domain';
import { cn } from './cn';

export type StatusPillSize = 'sm' | 'md';

export interface StatusPillProps {
  readonly status?: DomainStatus;
  readonly presentation?: StatusPresentation;
  readonly tone?: SemanticTone;
  readonly label?: string;
  readonly size?: StatusPillSize;
  readonly showDot?: boolean;
  readonly title?: string;
  readonly className?: string;
}

function getToneSurfaceClasses(
  tone: SemanticTone,
  status: DomainStatus | undefined,
): string {
  if (status === 'unknown') {
    return 'bg-surface border-dashed border-border-strong text-ink-secondary';
  }
  if (status === 'interrupted') {
    return 'bg-warning-bg border-dashed border-warning-border text-warning-text';
  }
  switch (tone) {
    case 'info':
      return 'bg-info-bg border-info-border text-info-text';
    case 'success':
      return 'bg-success-bg border-success-border text-success-text';
    case 'danger':
      return 'bg-danger-bg border-danger-border text-danger-text';
    case 'warning':
      return 'bg-warning-bg border-warning-border text-warning-text';
    case 'neutral':
      return 'bg-neutral-bg border-neutral-border text-neutral-text';
    default: {
      const _exhaustive: never = tone;
      return _exhaustive;
    }
  }
}

function getDotColorClass(tone: SemanticTone): string {
  switch (tone) {
    case 'info':
      return 'bg-info-solid';
    case 'success':
      return 'bg-success-solid';
    case 'danger':
      return 'bg-danger-solid';
    case 'warning':
      return 'bg-warning-solid';
    case 'neutral':
      return 'bg-neutral-solid';
    default: {
      const _exhaustive: never = tone;
      return _exhaustive;
    }
  }
}

/**
 * 语义状态胶囊：
 * - 覆盖五套高对比度语义色阶
 * - running 显示呼吸脉冲圆点
 * - interrupted 显示虚线琥珀边框
 * - unknown 显示白底虚线边框
 */
export function StatusPill({
  status,
  presentation,
  tone,
  label,
  size = 'md',
  showDot = true,
  title,
  className,
}: StatusPillProps) {
  const resolvedPresentation =
    presentation ??
    (status !== undefined ? getStatusPresentation(status) : undefined);

  const resolvedStatus = resolvedPresentation?.status ?? status;
  const resolvedTone: SemanticTone =
    tone ?? resolvedPresentation?.tone ?? 'neutral';
  const resolvedLabel = label ?? resolvedPresentation?.label ?? '';
  const isRunning = resolvedStatus === 'running';

  return (
    <span
      data-status-pill="true"
      data-status={resolvedStatus}
      data-tone={resolvedTone}
      title={title}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-pill border font-medium whitespace-nowrap select-none',
        size === 'sm' ? 'px-2 py-0.5 text-meta' : 'px-2.5 py-0.5 text-table',
        getToneSurfaceClasses(resolvedTone, resolvedStatus),
        className,
      )}
    >
      {showDot ? (
        <span
          aria-hidden="true"
          data-pulse={isRunning ? 'true' : undefined}
          className={cn(
            'inline-block shrink-0 rounded-pill',
            size === 'sm' ? 'h-1.5 w-1.5' : 'h-2 w-2',
            getDotColorClass(resolvedTone),
            isRunning && 'animate-pulse',
          )}
        />
      ) : null}
      <span>{resolvedLabel}</span>
    </span>
  );
}
