import { AlertCircle, Clock, Coins, FolderGit2, Layers } from 'lucide-react';
import { CopyButton, StatusPill } from '../../ui';
import type { RunHeaderViewModel } from './contracts';

export interface RunSummaryHeaderProps {
  readonly header: RunHeaderViewModel;
}

/**
 * 运行详情摘要头：
 * - 展示工作流、执行状态、实现验收、需求摘要、短 ID、项目与工作区路径、耗时、起止时间与 Token 用量
 * - 存在运行级错误时以左侧 3px 实线红边横幅完整展示
 */
export function RunSummaryHeader({ header }: RunSummaryHeaderProps) {
  return (
    <section
      aria-label="运行摘要"
      className="rounded-md border border-border-subtle bg-surface"
    >
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill presentation={header.statusPresentation} size="md" />
              <StatusPill
                presentation={header.acceptancePresentation}
                size="sm"
              />
              <span className="rounded-xs border border-border-default bg-surface-subtle px-1.5 py-0.5 font-mono text-meta font-medium text-ink-secondary">
                {header.workflow}
              </span>
              <span className="inline-flex items-center gap-1 font-mono text-meta text-ink-muted tabular-nums">
                <span title={header.runId}>{header.shortId}</span>
                <CopyButton
                  text={header.runId}
                  label=""
                  copiedLabel="已复制"
                  ariaLabel="复制运行 ID"
                  size="sm"
                />
              </span>
            </div>

            <h1 className="text-page-title font-semibold text-ink-primary break-words">
              {header.displayTitle}
            </h1>
          </div>

          <dl className="flex flex-wrap items-center gap-4 text-meta text-ink-secondary tabular-nums">
            <div className="flex items-center gap-1.5">
              <Clock
                aria-hidden="true"
                className="h-3.5 w-3.5 text-ink-muted"
              />
              <dt className="sr-only">耗时</dt>
              <dd className="font-mono font-medium text-ink-primary">
                {header.elapsedLabel}
              </dd>
            </div>
            <div className="flex items-center gap-1.5">
              <Coins
                aria-hidden="true"
                className="h-3.5 w-3.5 text-ink-muted"
              />
              <dt className="sr-only">Token 用量</dt>
              <dd className="font-mono font-medium text-ink-primary">
                {header.totalTokensLabel}
              </dd>
            </div>
            <div className="flex items-center gap-1.5">
              <Layers
                aria-hidden="true"
                className="h-3.5 w-3.5 text-ink-muted"
              />
              <dt className="sr-only">执行与阶段数</dt>
              <dd>
                {header.executionCount} 次执行 · {header.stageCount} 阶段
              </dd>
            </div>
          </dl>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border-subtle pt-2.5 text-meta text-ink-secondary">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <FolderGit2
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-accent"
            />
            <span className="font-medium text-ink-primary whitespace-pre">
              {header.projectLabel}
            </span>
            <span
              title={header.checkout}
              className="truncate font-mono text-ink-muted whitespace-pre"
            >
              {header.checkoutDisplay}
            </span>
          </span>

          <span className="font-mono text-ink-muted tabular-nums">
            开始 {header.startedAtLabel}
            {header.endedAt !== null ? ` · 结束 ${header.endedAtLabel}` : ''}
          </span>
        </div>

        {header.error !== null ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-sm border border-danger-border border-l-[3px] border-l-danger-solid bg-danger-bg/60 px-3 py-2 text-table text-danger-text"
          >
            <AlertCircle
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">
              {header.error}
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
