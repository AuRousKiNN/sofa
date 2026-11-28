import { useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from './cn';

export type CollapsibleCardTone = 'default' | 'danger' | 'warning' | 'accent';

export interface CollapsibleCardBaseProps {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly badge?: ReactNode;
  readonly actions?: ReactNode;
  readonly tone?: CollapsibleCardTone;
  readonly className?: string;
  readonly contentClassName?: string;
  readonly children: ReactNode;
}

export type CollapsibleCardProps = CollapsibleCardBaseProps &
  (
    | {
        readonly defaultOpen?: boolean;
        readonly open?: never;
        readonly onOpenChange?: (nextOpen: boolean) => void;
      }
    | {
        readonly open: boolean;
        readonly onOpenChange: (nextOpen: boolean) => void;
        readonly defaultOpen?: never;
      }
  );

function getCardToneClasses(tone: CollapsibleCardTone): string {
  switch (tone) {
    case 'danger':
      return 'border-danger-alert-border border-l-[3px] border-l-danger-solid bg-surface';
    case 'warning':
      return 'border-warning-border bg-surface';
    case 'accent':
      return 'border-accent bg-surface';
    case 'default':
      return 'border-border-default bg-surface';
    default: {
      const _exhaustive: never = tone;
      return _exhaustive;
    }
  }
}

/**
 * 基于语义原生 HTML（<details> / <summary>）的折叠卡片组件：
 * - 支持非受控（defaultOpen）与受控（open + onOpenChange）两种模式
 * - 头部 actions 插槽点击不误触折叠切换
 */
export function CollapsibleCard({
  title,
  subtitle,
  badge,
  actions,
  defaultOpen = false,
  open,
  onOpenChange,
  tone = 'default',
  className,
  contentClassName,
  children,
}: CollapsibleCardProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : uncontrolledOpen;

  return (
    <details
      open={isOpen}
      onToggle={(event) => {
        if (isControlled) return;
        const nextOpen = event.currentTarget.open;
        setUncontrolledOpen(nextOpen);
        onOpenChange?.(nextOpen);
      }}
      className={cn(
        'group overflow-hidden rounded-cell border',
        getCardToneClasses(tone),
        className,
      )}
    >
      <summary
        onClick={(event) => {
          if (isControlled) {
            event.preventDefault();
            onOpenChange?.(!open);
          }
        }}
        className="flex list-none items-center justify-between gap-2 bg-surface-muted px-3 py-2 text-left transition-colors select-none hover:bg-surface-hover-strong/70 cursor-pointer [&::-webkit-details-marker]:hidden"
      >
        <div className="flex min-w-0 items-center gap-2">
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'h-4 w-4 shrink-0 text-ink-muted transition-transform',
              isOpen && 'rotate-90 text-ink-secondary',
            )}
          />
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-body font-semibold text-ink-primary">
              {title}
            </span>
            {badge !== undefined ? (
              <span className="shrink-0">{badge}</span>
            ) : null}
            {subtitle !== undefined ? (
              <span className="text-meta text-ink-muted">{subtitle}</span>
            ) : null}
          </div>
        </div>

        {actions !== undefined ? (
          <div
            className="flex shrink-0 items-center gap-1.5"
            onClick={(event) => {
              event.stopPropagation();
            }}
          >
            {actions}
          </div>
        ) : null}
      </summary>

      <div
        className={cn(
          'border-t border-border-subtle bg-surface p-3',
          contentClassName,
        )}
      >
        {children}
      </div>
    </details>
  );
}
