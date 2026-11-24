import {
  getStatusPresentation,
  type DomainStatus,
  type SemanticTone,
  type StatusPresentation,
} from '../domain';
import { cn } from './cn';
import { getToneDotClass, getToneSurfaceClasses } from './tone-styles';

export type StatusPillSize = 'sm' | 'md';

interface StatusPillBaseProps {
  readonly size?: StatusPillSize;
  readonly showDot?: boolean;
  readonly title?: string;
  readonly className?: string;
}

export type StatusPillProps = StatusPillBaseProps &
  (
    | {
        readonly presentation: StatusPresentation;
        readonly status?: undefined;
        readonly tone?: SemanticTone;
        readonly label?: string;
      }
    | {
        readonly status: DomainStatus;
        readonly presentation?: undefined;
        readonly tone?: SemanticTone;
        readonly label?: string;
      }
    | {
        readonly tone: SemanticTone;
        readonly label: string;
        readonly status?: undefined;
        readonly presentation?: undefined;
      }
  );

/**
 * 语义状态胶囊：
 * - 覆盖五套高对比度语义色阶
 * - running 显示呼吸脉冲圆点
 * - interrupted 显示虚线琥珀边框
 * - unknown 显示白底虚线边框
 */
export function StatusPill(props: StatusPillProps) {
  const { size = 'md', showDot = true, title, className } = props;

  const resolvedPresentation =
    props.presentation ??
    (props.status !== undefined
      ? getStatusPresentation(props.status)
      : undefined);

  const resolvedStatus = resolvedPresentation?.status ?? props.status;
  const resolvedTone: SemanticTone =
    props.tone ?? resolvedPresentation?.tone ?? 'neutral';
  const resolvedLabel = props.label ?? resolvedPresentation?.label ?? '';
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
            getToneDotClass(resolvedTone),
            isRunning && 'animate-pulse',
          )}
        />
      ) : null}
      <span>{resolvedLabel}</span>
    </span>
  );
}
