import {
  AlertOctagon,
  Clock,
  Cpu,
  GitCommitHorizontal,
  Maximize2,
  Minimize2,
  RefreshCw,
} from 'lucide-react';
import type { AttemptId } from '../../api';
import { EXPLICIT_UNKNOWN, type SemanticTone } from '../../domain';
import { cn, ContextUsageBar, CopyButton, StatusPill } from '../../ui';
import type {
  InspectorHeaderViewModel,
  PinnedErrorBannerViewModel,
  SiblingAttemptPill,
} from './contracts';

export interface MatrixCollapseToggleProps {
  readonly collapsed: boolean;
  readonly onToggle: () => void;
  readonly className?: string;
}

/** 检验器右上角展开/收起上方矩阵开关。 */
export function MatrixCollapseToggle({
  collapsed,
  onToggle,
  className,
}: MatrixCollapseToggleProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={collapsed}
      aria-label={collapsed ? '展开上方矩阵' : '收起上方矩阵'}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-sm border border-border-default bg-surface px-2.5 py-1 text-table font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary cursor-pointer',
        className,
      )}
    >
      {collapsed ? (
        <Minimize2 aria-hidden="true" className="h-3.5 w-3.5" />
      ) : (
        <Maximize2 aria-hidden="true" className="h-3.5 w-3.5" />
      )}
      <span>{collapsed ? '展开矩阵' : '收起矩阵'}</span>
    </button>
  );
}

function getSiblingDotClass(tone: SemanticTone): string {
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

export interface InspectorHeaderProps {
  readonly header: InspectorHeaderViewModel;
  readonly matrixCollapsed: boolean;
  readonly refreshing: boolean;
  readonly onToggleMatrixCollapsed: () => void;
  readonly onSelectAttempt: (attemptId: AttemptId) => void;
}

/**
 * 阶段尝试检验器固定摘要头：
 * - 展示轮次、执行、尝试标识、阶段状态、等宽耗时、可复制 reviewBase SHA
 * - 角色尝试前置展示模型名、Provider、reasoningEffort、总 Token 与三段阈值上下文窗口占比条
 * - 同阶段多次尝试时提供紧凑切换胶囊
 */
export function InspectorHeader({
  header,
  matrixCollapsed,
  refreshing,
  onToggleMatrixCollapsed,
  onSelectAttempt,
}: InspectorHeaderProps) {
  const { roleMeta, siblingAttempts } = header;

  return (
    <header className="sticky top-0 z-20 border-b border-border-subtle bg-surface px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-xs border border-border-default bg-surface-inset px-1.5 py-0.5 font-mono text-meta font-semibold text-ink-primary tabular-nums">
            R{header.round}
          </span>
          <h2 className="text-section-title font-semibold text-ink-primary">
            {header.stageLabel}
          </h2>
          <span className="font-mono text-meta text-ink-muted">
            {header.stageKey}
          </span>
          <StatusPill
            status={header.status}
            tone={header.statusTone}
            label={header.statusLabel}
            size="sm"
          />
          <span className="inline-flex items-center gap-1 rounded-xs bg-surface-subtle px-1.5 py-0.5 font-mono text-meta text-ink-secondary tabular-nums">
            <span>E{header.executionAttempt}</span>
            <span aria-hidden="true">·</span>
            <span>#{header.attemptNumber}</span>
            <span aria-hidden="true">·</span>
            <span title={header.attemptId}>{header.attemptShortId}</span>
          </span>
          <span
            className="inline-flex items-center gap-1 font-mono text-table text-ink-secondary tabular-nums"
            title={`开始: ${header.startedAt}${header.endedAt ? ` · 结束: ${header.endedAt}` : ''}`}
          >
            <Clock aria-hidden="true" className="h-3.5 w-3.5 text-ink-muted" />
            <span>{header.elapsedLabel}</span>
          </span>
          {header.reviewBaseSha !== null &&
          header.reviewBaseShortSha !== null ? (
            <span className="inline-flex items-center gap-1 rounded-xs border border-border-subtle bg-surface-subtle px-1.5 py-0.5 font-mono text-meta text-ink-secondary">
              <GitCommitHorizontal
                aria-hidden="true"
                className="h-3.5 w-3.5 text-ink-muted"
              />
              <span className="text-ink-muted">reviewBase</span>
              <code
                title={header.reviewBaseSha}
                className="font-semibold text-ink-primary"
              >
                {header.reviewBaseShortSha}
              </code>
              <CopyButton
                text={header.reviewBaseSha}
                ariaLabel="复制 reviewBase SHA"
                size="xs"
                iconOnly
              />
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {refreshing ? (
            <span
              className="inline-flex items-center gap-1 text-meta text-ink-muted"
              aria-live="polite"
            >
              <RefreshCw
                aria-hidden="true"
                className="h-3 w-3 animate-spin text-accent"
              />
              <span>更新中</span>
            </span>
          ) : null}
          <MatrixCollapseToggle
            collapsed={matrixCollapsed}
            onToggle={onToggleMatrixCollapsed}
          />
        </div>
      </div>

      {roleMeta !== null ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-sm border border-border-subtle bg-surface-subtle px-2.5 py-1.5 text-table">
          <span className="inline-flex items-center gap-1.5 font-medium text-ink-primary">
            {roleMeta.modelIcon !== null ? (
              <img
                src={roleMeta.modelIcon}
                alt=""
                aria-hidden="true"
                className="h-4 w-4 shrink-0 rounded-xs object-contain"
              />
            ) : (
              <Cpu aria-hidden="true" className="h-3.5 w-3.5 text-ink-muted" />
            )}
            <span className="font-mono">
              {roleMeta.agentMeta.model ?? EXPLICIT_UNKNOWN}
            </span>
          </span>

          <span className="text-meta text-ink-secondary">
            Provider:{' '}
            <span className="font-mono text-ink-primary">
              {roleMeta.agentMeta.provider ?? EXPLICIT_UNKNOWN}
            </span>
          </span>

          <span className="text-meta text-ink-secondary">
            推理强度:{' '}
            <span className="font-mono text-ink-primary">
              {roleMeta.agentMeta.reasoningEffort ?? EXPLICIT_UNKNOWN}
            </span>
          </span>

          <span className="text-meta text-ink-secondary tabular-nums">
            总 Token:{' '}
            <span className="font-mono font-medium text-ink-primary">
              {roleMeta.totalTokensLabel}
            </span>
          </span>

          <div className="inline-flex items-center gap-1.5">
            <span className="text-meta text-ink-secondary">上下文:</span>
            <ContextUsageBar stats={roleMeta.contextWindowStats} compact />
          </div>

          {roleMeta.simulated ? (
            <span className="rounded-pill border border-warning-border bg-warning-bg px-2 py-0.5 text-micro font-medium text-warning-text">
              模拟数据
            </span>
          ) : null}
        </div>
      ) : null}

      {siblingAttempts.length > 1 ? (
        <div
          className="mt-2.5 flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="同阶段尝试切换"
        >
          <span className="text-meta font-medium text-ink-muted">
            同阶段尝试 ({siblingAttempts.length}):
          </span>
          {siblingAttempts.map((pill: SiblingAttemptPill) => (
            <button
              key={pill.attemptId}
              type="button"
              aria-pressed={pill.active}
              onClick={() => onSelectAttempt(pill.attemptId)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-pill border px-2 py-0.5 font-mono text-meta transition-colors cursor-pointer tabular-nums',
                pill.active
                  ? 'border-accent bg-accent-soft font-semibold text-accent'
                  : 'border-border-default bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'inline-block h-1.5 w-1.5 shrink-0 rounded-pill',
                  getSiblingDotClass(pill.statusTone),
                )}
              />
              <span>{pill.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </header>
  );
}

export interface PinnedErrorBannerProps {
  readonly banner: PinnedErrorBannerViewModel;
}

/**
 * 置顶错误横幅：
 * - 紧贴摘要头下方，左侧 3px 实线红边
 * - 完整展示尝试错误与所属执行清理错误原文并支持一键复制，绝不隐藏在折叠区
 */
export function PinnedErrorBanner({ banner }: PinnedErrorBannerProps) {
  return (
    <div
      role="alert"
      data-testid="inspector-error-banner"
      className="border-b border-danger-border border-l-[3px] border-l-danger-solid bg-danger-bg px-4 py-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <AlertOctagon
            aria-hidden="true"
            className="mt-0.5 h-4 w-4 shrink-0 text-danger-solid"
          />
          <div className="min-w-0 flex-1 space-y-2">
            {banner.attemptError !== null ? (
              <div>
                <div className="text-meta font-semibold text-danger-text">
                  阶段尝试错误
                </div>
                <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words font-mono text-table leading-relaxed text-danger-text">
                  {banner.attemptError}
                </pre>
              </div>
            ) : null}

            {banner.cleanupErrors.length > 0 ? (
              <div>
                <div className="text-meta font-semibold text-danger-text">
                  执行清理错误 ({banner.cleanupErrors.length})
                </div>
                <ul className="mt-1 space-y-1">
                  {banner.cleanupErrors.map((err, idx) => (
                    <li
                      key={`${idx}-${err.slice(0, 32)}`}
                      className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-table leading-relaxed text-danger-text"
                    >
                      {err}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </div>

        <CopyButton
          text={banner.copyText}
          label="复制错误"
          ariaLabel="复制完整错误信息"
          size="xs"
          className="shrink-0"
        />
      </div>
    </div>
  );
}
