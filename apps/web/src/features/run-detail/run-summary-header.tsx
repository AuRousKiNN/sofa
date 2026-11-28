import { AlertCircle, Filter } from 'lucide-react';
import { cn, CopyButton, StatusPill } from '../../ui';
import type { RunHeaderViewModel } from './contracts';

export interface RunSummaryHeaderProps {
  readonly header: RunHeaderViewModel;
  readonly onSelectExecutionFilter?:
    ((executionAttempt: number | null) => void) | undefined;
}

/**
 * 运行详情顶部通栏摘要头（对齐 Issue #34 方案 B `.vb-run-header`）：
 * - 全宽白底通栏 + 底部 1px 默认边框
 * - 左侧状态胶囊 + 标题行，下方等宽元信息条（ID、项目/工作区、工作流、验收、耗时、Token 与起止时间）
 * - 右侧 Execution 聚焦按钮组（点击仅高亮该 Execution 的矩阵尝试，其余降透明度）
 * - 存在运行级错误时展示 `.vb-alert` 醒目错误横幅
 */
export function RunSummaryHeader({
  header,
  onSelectExecutionFilter,
}: RunSummaryHeaderProps) {
  const executions = header.executions ?? [];
  const selectedExec = header.selectedExecutionAttempt ?? null;

  return (
    <header
      aria-label="运行摘要"
      className="border-b border-border-default bg-surface px-[22px] py-[14px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <StatusPill presentation={header.statusPresentation} size="md" />
            <h1 className="m-0 text-page-title font-bold text-ink-primary break-words">
              {header.displayTitle}
            </h1>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px] text-ink-secondary tabular-nums">
            <span className="inline-flex items-center gap-1">
              <span title={header.runId}>{header.shortId}</span>
              <CopyButton
                text={header.runId}
                label=""
                copiedLabel="已复制"
                ariaLabel="复制运行 ID"
                size="xs"
                iconOnly
              />
            </span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-pre font-medium text-ink-primary">
              {header.workflow}
            </span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex min-w-0 items-center gap-1">
              <span className="whitespace-pre">{header.projectLabel}</span>
              {header.projectKind === 'explicit' ? (
                <>
                  <span aria-hidden="true">/</span>
                  <span
                    title={header.checkout}
                    className="truncate whitespace-pre text-ink-muted"
                  >
                    {header.checkoutDisplay}
                  </span>
                </>
              ) : null}
            </span>
            <span aria-hidden="true">·</span>
            <span>验收：{header.acceptancePresentation.label}</span>
            <span aria-hidden="true">·</span>
            <span>耗时 {header.elapsedLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{header.totalTokensLabel} tok</span>
            <span aria-hidden="true">·</span>
            <span className="text-ink-muted">
              开始 {header.startedAtLabel}
              {header.endedAt !== null ? ` · 结束 ${header.endedAtLabel}` : ''}
            </span>
          </div>
        </div>

        {executions.length > 0 && onSelectExecutionFilter !== undefined ? (
          <div
            role="group"
            aria-label="Execution 聚焦筛选"
            className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-secondary"
          >
            <Filter aria-hidden="true" className="h-[13px] w-[13px]" />
            <span>Execution 聚焦：</span>
            <button
              type="button"
              aria-pressed={selectedExec === null}
              onClick={() => onSelectExecutionFilter(null)}
              className={cn(
                'rounded-sm border px-2.5 py-1 text-[12px] transition-colors cursor-pointer',
                selectedExec === null
                  ? 'border-accent bg-accent font-semibold text-surface'
                  : 'border-border-default bg-surface-muted text-ink-primary hover:bg-surface-hover-strong',
              )}
            >
              全部 ({executions.length})
            </button>
            {executions.map((ex) => {
              const active = selectedExec === ex.attempt;
              return (
                <button
                  key={ex.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectExecutionFilter(ex.attempt)}
                  className={cn(
                    'rounded-sm border px-2.5 py-1 text-[12px] transition-colors cursor-pointer tabular-nums',
                    active
                      ? 'border-accent bg-accent font-semibold text-surface'
                      : 'border-border-default bg-surface-muted text-ink-primary hover:bg-surface-hover-strong',
                  )}
                >
                  Exec #{ex.attempt} ({ex.statusLabel})
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-2 font-mono text-[12px] text-ink-secondary tabular-nums">
            <span>{header.executionCount} 次执行</span>
            <span aria-hidden="true">·</span>
            <span>{header.stageCount} 阶段</span>
          </div>
        )}
      </div>

      {header.error !== null ? (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-cell border border-danger-alert-border bg-danger-pill-bg px-3 py-2 text-table text-danger-text"
        >
          <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">
            {header.error}
          </p>
        </div>
      ) : null}
    </header>
  );
}
