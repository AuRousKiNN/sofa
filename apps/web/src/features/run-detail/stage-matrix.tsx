import type { MouseEvent } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Pause,
  Play,
  RotateCcw,
  X,
} from 'lucide-react';
import type { AttemptId } from '../../api';
import type { DomainStatus } from '../../domain';
import {
  cn,
  getToneDotClass,
  getToneMatrixCellClasses,
  isPlainLeftClick,
} from '../../ui';
import type {
  StageMatrixAttemptCardViewModel,
  StageMatrixViewModel,
} from './contracts';

export interface StageMatrixProps {
  readonly matrix: StageMatrixViewModel;
  readonly onSelectAttempt: (attemptId: AttemptId) => void;
  readonly onToggleCollapsed: () => void;
}

function renderStatusIcon(status: DomainStatus) {
  switch (status) {
    case 'completed':
    case 'passed':
    case 'approved':
      return (
        <Check
          aria-hidden="true"
          className="h-3 w-3 shrink-0 text-success-solid"
        />
      );
    case 'failed':
    case 'rejected':
      return (
        <X aria-hidden="true" className="h-3 w-3 shrink-0 text-danger-solid" />
      );
    case 'interrupted':
      return (
        <Pause
          aria-hidden="true"
          className="h-3 w-3 shrink-0 text-warning-solid"
        />
      );
    case 'running':
      return (
        <span className="inline-flex shrink-0 items-center gap-1">
          <span
            aria-hidden="true"
            data-pulse="true"
            className={cn(
              'inline-block h-1.5 w-1.5 animate-pulse rounded-pill',
              getToneDotClass('info'),
            )}
          />
          <Play
            aria-hidden="true"
            className="h-3 w-3 shrink-0 text-info-solid"
          />
        </span>
      );
    case 'pending':
    case 'unknown':
      return (
        <span
          aria-hidden="true"
          className={cn(
            'inline-block h-1.5 w-1.5 shrink-0 rounded-pill',
            getToneDotClass('neutral'),
          )}
        />
      );
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

/**
 * 方案 B：轮次 × 阶段状态矩阵
 * - 精密折叠表格网格（`border-collapse`），表头双行（中文简称 + 等宽 stageKey）
 * - 轮次列展示轮次标题与 Execution 恢复标签（`E#1` / 琥珀色 `E#2+`）
 * - 单元格内纵向堆叠可点击的尝试卡片（双行信息：状态图标+标签+尝试序号 / 耗时+Token或提交摘要）
 * - 选中态叠加深青实线边框与 2px 强调外环；被 Execution 聚焦过滤的尝试自动降透明度
 */
export function StageMatrix({
  matrix,
  onSelectAttempt,
  onToggleCollapsed,
}: StageMatrixProps) {
  function handleAttemptClick(
    event: MouseEvent<HTMLAnchorElement>,
    attemptId: AttemptId | null,
  ): void {
    if (!isPlainLeftClick(event)) return;
    if (attemptId === null) return;
    event.preventDefault();
    onSelectAttempt(attemptId);
  }

  return (
    <section
      aria-label="轮次与阶段状态矩阵"
      className="overflow-hidden rounded-lg border border-border-default bg-surface"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-muted bg-surface-muted px-4 py-2.5 text-table">
        <div className="flex flex-wrap items-center gap-2.5">
          <strong className="font-bold text-ink-primary">
            轮次 × 阶段状态矩阵
          </strong>
          <span className="font-mono text-meta text-ink-muted tabular-nums">
            {matrix.rows.length} 轮 · {matrix.columns.length} 阶段
          </span>
        </div>

        <div className="flex items-center gap-3">
          <span className="hidden text-meta text-ink-muted xl:inline">
            点击任意单元格或内部尝试标签，下方工作台立即联动下钻
          </span>
          <button
            type="button"
            aria-expanded={!matrix.collapsed}
            onClick={onToggleCollapsed}
            className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2.5 py-1 text-meta font-semibold text-ink-primary transition-colors hover:bg-surface-hover-strong cursor-pointer"
          >
            {matrix.collapsed ? (
              <>
                <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
                <span>展开矩阵</span>
              </>
            ) : (
              <>
                <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" />
                <span>收起矩阵</span>
              </>
            )}
          </button>
        </div>
      </div>

      {matrix.collapsed ? null : matrix.rows.length === 0 ||
        matrix.columns.length === 0 ? (
        <p className="px-4 py-6 text-center text-meta text-ink-muted">
          当前运行尚未记录阶段矩阵数据。
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] table-fixed border-collapse text-left">
            <thead>
              <tr>
                <th
                  scope="col"
                  className="w-[156px] border-r border-b border-border-default bg-surface-subtle px-2.5 py-[9px] text-left text-[12px] font-semibold text-ink-secondary"
                >
                  轮次 / Execution
                </th>
                {matrix.columns.map((col) => (
                  <th
                    key={col.key}
                    scope="col"
                    title={col.description}
                    className="border-r border-b border-border-default bg-surface-subtle px-2.5 py-[9px] text-left last:border-r-0"
                  >
                    <div className="flex flex-col gap-px">
                      <span className="text-table font-bold text-ink-primary">
                        {col.shortLabel}
                      </span>
                      <span className="font-mono text-[11px] font-normal text-ink-muted">
                        {col.key}
                      </span>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row) => {
                const roundExecs = row.executions ?? [];
                return (
                  <tr key={row.round} className="group/row">
                    <th
                      scope="row"
                      className="border-r border-b border-border-subtle bg-surface-subtle px-2.5 py-[9px] text-left align-top font-normal group-last/row:border-b-0"
                    >
                      <div className="text-[13px] font-bold text-ink-primary">
                        {row.roundLabel}
                      </div>
                      {roundExecs.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {roundExecs.map((exNum) => (
                            <span
                              key={exNum}
                              className={cn(
                                'inline-flex items-center gap-[3px] rounded-xs px-1.5 py-px font-mono text-micro tabular-nums',
                                exNum > 1
                                  ? 'bg-warning-pill-bg font-semibold text-warning-text'
                                  : 'bg-surface-inset text-ink-secondary',
                              )}
                            >
                              {exNum > 1 ? (
                                <RotateCcw
                                  aria-hidden="true"
                                  className="h-2.5 w-2.5"
                                />
                              ) : null}
                              <span>E#{exNum}</span>
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </th>

                    {matrix.columns.map((col) => {
                      const cell = row.cells[col.key];
                      if (cell === undefined) {
                        return (
                          <td
                            key={col.key}
                            className="border-r border-b border-border-subtle px-2.5 py-[9px] align-top last:border-r-0 group-last/row:border-b-0"
                          >
                            <div className="py-3.5 text-center text-[13px] text-ink-placeholder">
                              <span aria-label="未执行">—</span>
                            </div>
                          </td>
                        );
                      }

                      const attemptCards = cell.attemptCards;
                      if (
                        attemptCards !== undefined &&
                        attemptCards.length > 0
                      ) {
                        const primaryAttemptId =
                          cell.targetAttemptId ?? cell.latestAttemptId;

                        return (
                          <td
                            key={col.key}
                            className="border-r border-b border-border-subtle px-2.5 py-[9px] align-top last:border-r-0 group-last/row:border-b-0"
                          >
                            <div className="flex flex-col gap-1.5">
                              {attemptCards.map(
                                (
                                  card: StageMatrixAttemptCardViewModel,
                                  idx: number,
                                ) => {
                                  const isPrimaryTestTarget =
                                    card.attemptId === primaryAttemptId ||
                                    (primaryAttemptId === null &&
                                      idx === attemptCards.length - 1);

                                  return (
                                    <a
                                      key={card.attemptId}
                                      href={card.href}
                                      data-testid={
                                        isPrimaryTestTarget
                                          ? `matrix-cell-${cell.round}-${cell.stageKey}`
                                          : undefined
                                      }
                                      data-matrix-cell="true"
                                      data-status={card.status}
                                      data-selected={
                                        card.selected ? 'true' : 'false'
                                      }
                                      data-attempt-id={card.attemptId}
                                      aria-current={
                                        card.selected ? 'true' : undefined
                                      }
                                      aria-label={`${row.roundLabel} ${cell.stageLabel}：${card.statusPresentation.label}`}
                                      onClick={(event) => {
                                        handleAttemptClick(
                                          event,
                                          card.attemptId,
                                        );
                                      }}
                                      className={cn(
                                        'block w-full rounded-cell border px-[9px] py-[7px] text-left transition-[transform,box-shadow,opacity] duration-150',
                                        getToneMatrixCellClasses(
                                          card.statusPresentation.tone,
                                          card.status,
                                        ),
                                        card.selected &&
                                          'border-solid border-accent shadow-[var(--shadow-selected)]',
                                        card.dimmed && 'opacity-[0.28]',
                                      )}
                                    >
                                      <div className="flex items-center gap-[5px] text-[12px] font-bold">
                                        {renderStatusIcon(card.status)}
                                        <span className="truncate">
                                          {card.statusPresentation.label}
                                        </span>
                                        {attemptCards.length > 1 ? (
                                          <span className="ml-auto shrink-0 font-mono text-micro font-normal text-ink-secondary tabular-nums">
                                            #{card.attemptNumber}
                                            {card.executionAttempt !== null
                                              ? `·E${card.executionAttempt}`
                                              : ''}
                                          </span>
                                        ) : null}
                                      </div>
                                      <div className="mt-1 flex items-center justify-between gap-1 font-mono text-[11px] text-ink-secondary tabular-nums">
                                        <span>{card.durationLabel}</span>
                                        {card.metaLabel !== null ? (
                                          <span className="truncate">
                                            {card.metaLabel}
                                          </span>
                                        ) : null}
                                      </div>
                                    </a>
                                  );
                                },
                              )}
                            </div>
                          </td>
                        );
                      }

                      // Fallback summary cell when attemptCards is absent
                      const cellClasses = cn(
                        'block w-full rounded-cell border px-[9px] py-[7px] text-left transition-[transform,box-shadow,opacity] duration-150',
                        getToneMatrixCellClasses(
                          cell.statusPresentation.tone,
                          cell.status,
                        ),
                        cell.selected &&
                          'border-solid border-accent shadow-[var(--shadow-selected)]',
                      );

                      const cellInner = (
                        <div className="flex items-center gap-[5px] text-[12px] font-bold">
                          {renderStatusIcon(cell.status)}
                          <span className="truncate">
                            {cell.statusPresentation.label}
                          </span>
                          {cell.attemptCount > 1 ? (
                            <span className="ml-auto shrink-0 font-mono text-micro font-normal text-ink-secondary tabular-nums">
                              ×{cell.attemptCount}
                            </span>
                          ) : null}
                        </div>
                      );

                      return (
                        <td
                          key={col.key}
                          className="border-r border-b border-border-subtle px-2.5 py-[9px] align-top last:border-r-0 group-last/row:border-b-0"
                        >
                          {cell.href !== null &&
                          cell.targetAttemptId !== null ? (
                            <a
                              href={cell.href}
                              data-testid={`matrix-cell-${cell.round}-${cell.stageKey}`}
                              data-matrix-cell="true"
                              data-status={cell.status}
                              data-selected={cell.selected ? 'true' : 'false'}
                              data-attempt-id={cell.targetAttemptId}
                              aria-current={cell.selected ? 'true' : undefined}
                              aria-label={`${row.roundLabel} ${cell.stageLabel}：${cell.statusPresentation.label}`}
                              onClick={(event) => {
                                handleAttemptClick(event, cell.targetAttemptId);
                              }}
                              className={cellClasses}
                            >
                              {cellInner}
                            </a>
                          ) : (
                            <div
                              data-testid={`matrix-cell-${cell.round}-${cell.stageKey}`}
                              data-matrix-cell="true"
                              data-status={cell.status}
                              data-selected={cell.selected ? 'true' : 'false'}
                              className={cellClasses}
                            >
                              {cellInner}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
