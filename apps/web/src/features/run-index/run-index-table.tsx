import type { MouseEvent } from 'react';
import { pushHistory } from '../../router';
import { cn, StatusPill } from '../../ui';
import type { RunIndexRowViewModel } from './contracts';

export interface RunIndexTableProps {
  readonly rows: readonly RunIndexRowViewModel[];
}

function isPlainLeftClick(event: MouseEvent<HTMLElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

function getProgressBarFillClass(row: RunIndexRowViewModel): string {
  if (
    row.status === 'failed' ||
    row.acceptance === 'failed' ||
    row.error !== null
  ) {
    return 'bg-danger-solid';
  }
  if (row.stageProgress.interrupted > 0 || row.status === 'interrupted') {
    return 'bg-warning-solid';
  }
  if (row.stageProgress.running > 0 || row.status === 'running') {
    return 'bg-info-solid';
  }
  if (row.stageProgressPct >= 100) {
    return 'bg-success-solid';
  }
  return 'bg-accent';
}

/**
 * 全宽高密度运行列表紧凑工程表格：
 * - 不渲染左侧目录栏，行内不堆叠工具芯片
 * - 按“状态/工作流、需求摘要、项目/工作区、阶段进度、实现验收、耗时/开始时间、Token 用量”顺序呈现
 * - `< 1024px` 窄屏自动隐藏次要列（Token、开始时间、完整路径）避免横向撑破
 */
export function RunIndexTable({ rows }: RunIndexTableProps) {
  function handleAnchorClick(
    event: MouseEvent<HTMLAnchorElement>,
    href: string,
  ): void {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    pushHistory(href);
  }

  function handleRowClick(
    event: MouseEvent<HTMLTableRowElement>,
    href: string,
  ): void {
    if (!isPlainLeftClick(event)) return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest('a, button, input, select, textarea') !== null
    ) {
      return;
    }
    pushHistory(href);
  }

  return (
    <div className="overflow-hidden rounded-md border border-border-subtle bg-surface">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-table">
          <thead>
            <tr className="border-b border-border-subtle bg-surface-subtle text-meta font-medium text-ink-muted">
              <th scope="col" className="w-36 px-3 py-2 whitespace-nowrap">
                状态 / 工作流
              </th>
              <th scope="col" className="px-3 py-2">
                需求摘要
              </th>
              <th scope="col" className="w-44 px-3 py-2 whitespace-nowrap">
                项目 / 工作区
              </th>
              <th scope="col" className="w-32 px-3 py-2 whitespace-nowrap">
                阶段进度
              </th>
              <th scope="col" className="w-24 px-3 py-2 whitespace-nowrap">
                实现验收
              </th>
              <th
                scope="col"
                className="w-36 px-3 py-2 text-right whitespace-nowrap"
              >
                耗时 / 开始时间
              </th>
              <th
                scope="col"
                className="hidden w-24 px-3 py-2 text-right whitespace-nowrap lg:table-cell"
              >
                Token 用量
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {rows.map((row) => {
              const hasFailureAccent =
                row.status === 'failed' ||
                row.acceptance === 'failed' ||
                row.error !== null;

              return (
                <tr
                  key={row.id}
                  onClick={(event) => {
                    handleRowClick(event, row.href);
                  }}
                  className={cn(
                    'group cursor-pointer align-top transition-colors hover:bg-surface-hover/60',
                    hasFailureAccent && 'border-l-[3px] border-l-danger-solid',
                  )}
                >
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <div className="flex flex-col items-start gap-1">
                      <StatusPill
                        presentation={row.statusPresentation}
                        size="sm"
                      />
                      <span className="font-mono text-meta text-ink-secondary">
                        {row.workflow}
                      </span>
                    </div>
                  </td>

                  <td className="max-w-md px-3 py-2.5">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-baseline gap-2">
                        <a
                          href={row.href}
                          onClick={(event) => {
                            handleAnchorClick(event, row.href);
                          }}
                          className="min-w-0 truncate font-medium text-ink-primary transition-colors group-hover:text-accent hover:underline"
                        >
                          {row.displayTitle}
                        </a>
                        <span className="shrink-0 font-mono text-micro text-ink-muted tabular-nums">
                          {row.shortId}
                        </span>
                      </div>
                      {row.error !== null ? (
                        <p
                          title={row.error}
                          className="truncate text-meta text-danger-text"
                        >
                          {row.error}
                        </p>
                      ) : null}
                    </div>
                  </td>

                  <td className="max-w-44 px-3 py-2.5">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <span
                          title={row.projectLabel}
                          className="truncate font-medium text-ink-primary whitespace-pre"
                        >
                          {row.projectLabel}
                        </span>
                      </div>
                      <p
                        title={row.checkout}
                        className="hidden truncate font-mono text-micro text-ink-muted whitespace-pre lg:block"
                      >
                        {row.checkoutDisplay}
                      </p>
                    </div>
                  </td>

                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center justify-between gap-2 text-meta tabular-nums">
                        <span className="font-medium text-ink-primary">
                          {row.stageProgress.completed}/
                          {row.stageProgress.total}
                        </span>
                        <span className="text-ink-muted">
                          {row.stageProgressPct}%
                        </span>
                      </div>
                      <div
                        role="progressbar"
                        aria-label="阶段进度"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={row.stageProgressPct}
                        className="h-1.5 w-full overflow-hidden rounded-pill bg-surface-inset"
                      >
                        <div
                          className={cn(
                            'h-full rounded-pill transition-[width]',
                            getProgressBarFillClass(row),
                          )}
                          style={{
                            width: `${Math.min(100, Math.max(0, row.stageProgressPct))}%`,
                          }}
                        />
                      </div>
                    </div>
                  </td>

                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <StatusPill
                      presentation={row.acceptancePresentation}
                      size="sm"
                    />
                  </td>

                  <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
                    <div className="font-mono font-medium text-ink-primary">
                      {row.elapsedLabel}
                    </div>
                    <div
                      title={row.startedAt}
                      className="hidden font-mono text-meta text-ink-muted lg:block"
                    >
                      {row.startedAtLabel}
                    </div>
                  </td>

                  <td className="hidden px-3 py-2.5 text-right whitespace-nowrap tabular-nums lg:table-cell">
                    <div className="font-mono text-ink-primary">
                      {row.totalTokensLabel}
                    </div>
                    {row.simulatedUsage ? (
                      <span className="text-micro text-ink-muted">模拟</span>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
