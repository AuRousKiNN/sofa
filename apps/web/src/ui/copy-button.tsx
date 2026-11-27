import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from './cn';

export type CopyButtonSize = 'xs' | 'sm';

export interface CopyButtonProps {
  readonly text: string;
  readonly label?: string;
  readonly copiedLabel?: string;
  readonly ariaLabel?: string;
  readonly size?: CopyButtonSize;
  readonly iconOnly?: boolean;
  readonly disabled?: boolean;
  readonly resetDelayMs?: number;
  readonly onCopied?: () => void;
  readonly className?: string;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 浏览器剪贴板受限时回退至临时文本域复制
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok =
      typeof document.execCommand === 'function' &&
      document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * 统一一键复制按钮：
 * - 点击复制到剪贴板并展示短暂「已复制」状态反馈
 * - 具备无障碍标签与卸载计时器清理
 */
export function CopyButton({
  text,
  label = '复制',
  copiedLabel = '已复制',
  ariaLabel,
  size = 'sm',
  iconOnly = false,
  disabled = false,
  resetDelayMs = 1600,
  onCopied,
  className,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const handleCopy = async (): Promise<void> => {
    if (disabled) return;
    const ok = await copyTextToClipboard(text);
    if (!ok || !mountedRef.current) return;

    setCopied(true);
    onCopied?.();

    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    timerRef.current = setTimeout(() => {
      if (mountedRef.current) {
        setCopied(false);
      }
      timerRef.current = null;
    }, resetDelayMs);
  };

  const resolvedAriaLabel = copied ? copiedLabel : (ariaLabel ?? label);
  const iconSizeClass = size === 'xs' ? 'h-3 w-3' : 'h-3.5 w-3.5';

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={resolvedAriaLabel}
      title={resolvedAriaLabel}
      data-copied={copied ? 'true' : 'false'}
      onClick={(event) => {
        event.stopPropagation();
        void handleCopy();
      }}
      className={cn(
        'inline-flex items-center gap-1 rounded-sm border font-medium transition-colors whitespace-nowrap select-none',
        'cursor-pointer disabled:cursor-not-allowed disabled:opacity-50',
        size === 'xs'
          ? iconOnly
            ? 'p-1 text-meta'
            : 'px-1.5 py-0.5 text-meta'
          : iconOnly
            ? 'p-1.5 text-table'
            : 'px-2 py-1 text-table',
        copied
          ? 'border-success-border bg-success-bg text-success-text'
          : 'border-border-default bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
        className,
      )}
    >
      {copied ? (
        <Check aria-hidden="true" className={cn(iconSizeClass, 'shrink-0')} />
      ) : (
        <Copy aria-hidden="true" className={cn(iconSizeClass, 'shrink-0')} />
      )}
      {iconOnly ? null : <span>{copied ? copiedLabel : label}</span>}
    </button>
  );
}
