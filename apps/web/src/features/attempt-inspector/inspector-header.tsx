import {
  AlertOctagon,
  Bot,
  Clock,
  Cpu,
  GitCommitHorizontal,
  Maximize2,
  Minimize2,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import type { AttemptId } from '../../api';
import { EXPLICIT_UNKNOWN } from '../../domain';
import {
  cn,
  ContextUsageBar,
  CopyButton,
  getToneDotClass,
  StatusPill,
} from '../../ui';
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
        'inline-flex items-center gap-1.5 rounded-sm border border-border-default bg-surface-muted px-2.5 py-1 text-meta font-semibold text-ink-primary transition-colors hover:bg-surface-hover-strong cursor-pointer',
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

export interface InspectorHeaderProps {
  readonly header: InspectorHeaderViewModel;
  readonly matrixCollapsed: boolean;
  readonly refreshing: boolean;
  readonly onToggleMatrixCollapsed: () => void;
  readonly onSelectAttempt: (attemptId: AttemptId) => void;
}

/**
 * 阶段尝试检验器固定摘要头（对齐 Issue #34 方案 B `.vb-wb-head` 与 `.vb-metric-strip`）：
 * - 顶部徽标条（轮次/执行/尝试标签、阶段类型标签、状态胶囊、等宽耗时与 reviewBase SHA）
 * - 角色尝试下方采用 4 列 `.vb-metric-strip` 指标条呈现模型、Provider/推理强度、总 Token 与上下文占用
 * - 同阶段多次尝试时提供紧凑切换按钮组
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
    <header className="rounded-t-lg border-b border-border-default bg-surface px-[18px] py-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-[7px]">
            <span className="inline-flex items-center gap-1 rounded-[5px] border border-border-default bg-surface-muted px-[7px] py-[2px] font-mono text-meta text-ink-secondary tabular-nums">
              <span>R{header.round}</span>
              <span aria-hidden="true">·</span>
              <span>E{header.executionAttempt}</span>
              <span aria-hidden="true">·</span>
              <span>#{header.attemptNumber}</span>
              <span aria-hidden="true">·</span>
              <span title={header.attemptId}>{header.attemptShortId}</span>
            </span>

            <span className="inline-flex items-center gap-1 rounded-[5px] bg-accent-soft px-[7px] py-[2px] text-meta font-semibold text-accent">
              {header.stageKind === 'role' ? (
                <Bot aria-hidden="true" className="h-3 w-3" />
              ) : (
                <Terminal aria-hidden="true" className="h-3 w-3" />
              )}
              <span>{header.stageKind === 'role' ? '角色' : '程序'}</span>
            </span>

            <StatusPill
              status={header.status}
              tone={header.statusTone}
              label={header.statusLabel}
              size="sm"
            />

            <span
              className="inline-flex items-center gap-1 font-mono text-meta text-ink-secondary tabular-nums"
              title={`开始: ${header.startedAt}${header.endedAt ? ` · 结束: ${header.endedAt}` : ''}`}
            >
              <Clock
                aria-hidden="true"
                className="h-3.5 w-3.5 text-ink-muted"
              />
              <span>{header.elapsedLabel}</span>
            </span>

            {header.reviewBaseSha !== null &&
            header.reviewBaseShortSha !== null ? (
              <span className="inline-flex items-center gap-1 rounded-[5px] border border-border-default bg-surface-muted px-[7px] py-[2px] font-mono text-meta text-ink-secondary">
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

          <div className="mt-2 flex flex-wrap items-baseline gap-2">
            <h2 className="m-0 text-[17px] font-bold text-ink-primary">
              {header.stageLabel}
            </h2>
            <span className="font-mono text-meta text-ink-muted">
              {header.stageKey}
            </span>
          </div>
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
        <div className="mt-3 grid grid-cols-2 gap-2 font-mono sm:grid-cols-4">
          <div className="flex min-w-0 flex-col gap-0.5 rounded-cell border border-border-subtle bg-surface-muted px-2.5 py-2">
            <span className="font-sans text-[11px] text-ink-muted">
              模型 / Provider
            </span>
            <div className="flex min-w-0 items-center gap-1.5 text-table font-bold text-ink-primary">
              {roleMeta.modelIcon !== null ? (
                <img
                  src={roleMeta.modelIcon}
                  alt=""
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 rounded-xs object-contain"
                />
              ) : (
                <Cpu
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 text-ink-muted"
                />
              )}
              <span className="truncate">
                {roleMeta.agentMeta.model ?? EXPLICIT_UNKNOWN}
              </span>
            </div>
            <span className="truncate text-[11px] text-ink-secondary">
              Provider: {roleMeta.agentMeta.provider ?? EXPLICIT_UNKNOWN}
            </span>
          </div>

          <div className="flex min-w-0 flex-col gap-0.5 rounded-cell border border-border-subtle bg-surface-muted px-2.5 py-2">
            <span className="font-sans text-[11px] text-ink-muted">
              推理强度
            </span>
            <strong className="truncate text-table font-bold text-ink-primary">
              {roleMeta.agentMeta.reasoningEffort ?? EXPLICIT_UNKNOWN}
            </strong>
            {roleMeta.simulated ? (
              <span className="mt-0.5 inline-flex w-fit rounded-pill bg-warning-pill-bg px-1.5 py-0 font-sans text-micro font-semibold text-warning-text">
                模拟数据
              </span>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-0.5 rounded-cell border border-border-subtle bg-surface-muted px-2.5 py-2">
            <span className="font-sans text-[11px] text-ink-muted">
              总 Tokens
            </span>
            <strong className="truncate text-table font-bold text-ink-primary tabular-nums">
              {roleMeta.totalTokensLabel}
            </strong>
          </div>

          <div className="flex min-w-0 flex-col gap-1 rounded-cell border border-border-subtle bg-surface-muted px-2.5 py-2">
            <span className="font-sans text-[11px] text-ink-muted">
              上下文占用
            </span>
            <ContextUsageBar stats={roleMeta.contextWindowStats} compact />
          </div>
        </div>
      ) : null}

      {siblingAttempts.length > 1 ? (
        <div
          className="mt-3 flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="同阶段尝试切换"
        >
          <span className="text-meta font-medium text-ink-secondary">
            同阶段尝试 ({siblingAttempts.length})：
          </span>
          {siblingAttempts.map((pill: SiblingAttemptPill) => (
            <button
              key={pill.attemptId}
              type="button"
              aria-pressed={pill.active}
              onClick={() => onSelectAttempt(pill.attemptId)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 font-mono text-meta transition-colors cursor-pointer tabular-nums',
                pill.active
                  ? 'border-accent bg-accent font-semibold text-surface'
                  : 'border-border-default bg-surface-muted text-ink-primary hover:bg-surface-hover-strong',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'inline-block h-1.5 w-1.5 shrink-0 rounded-pill',
                  pill.active ? 'bg-surface' : getToneDotClass(pill.statusTone),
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
 * 置顶错误横幅（对齐 Issue #34 方案 B `.vb-alert`）：
 * - 紧贴摘要头下方，浅红底色 + 危险警示边框 + 左侧 3px 实线红边
 * - 完整展示尝试错误与所属执行清理错误原文并支持一键复制，绝不隐藏在折叠区
 */
export function PinnedErrorBanner({ banner }: PinnedErrorBannerProps) {
  return (
    <div
      role="alert"
      data-testid="inspector-error-banner"
      className="border-b border-danger-alert-border border-l-[3px] border-l-danger-solid bg-danger-pill-bg px-[18px] py-3"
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
