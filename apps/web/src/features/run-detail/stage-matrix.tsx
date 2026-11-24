import type { MouseEvent } from 'react';
import { ChevronDown, ChevronUp, Grid2x2 } from 'lucide-react';
import type { AttemptId } from '../../api';
import type { DomainStatus, SemanticTone } from '../../domain';
import { cn } from '../../ui';
import type {
  StageMatrixCellViewModel,
  StageMatrixViewModel,
} from './contracts';

export interface StageMatrixProps {
  readonly matrix: StageMatrixViewModel;
  readonly onSelectAttempt: (attemptId: AttemptId) => void;
  readonly onToggleCollapsed: () => void;
}

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

function getMatrixCellClasses(
  status: DomainStatus,
  tone: SemanticTone,
): string {
  if (status === 'interrupted') {
    return 'bg-warning-bg border-dashed border-warning-border text-warning-text hover:bg-surface-hover/70';
  }
  if (status === 'unknown') {
    return 'bg-surface border-dashed border-border-strong text-ink-secondary hover:bg-surface-hover/50';
  }
  switch (tone) {
    case 'info':
      return 'bg-info-bg border-info-border text-info-text hover:bg-info-bg/80';
    case 'success':
      return 'bg-success-bg border-success-border text-success-text hover:bg-success-bg/80';
    case 'danger':
      return 'bg-danger-bg border-danger-border text-danger-text hover:bg-danger-bg/80';
    case 'warning':
      return 'bg-warning-bg border-warning-border text-warning-text hover:bg-warning-bg/80';
    case 'neutral':
      return 'bg-neutral-bg border-neutral-border text-neutral-text hover:bg-surface-hover/70';
    default: {
      const _exhaustive: never = tone;
      return _exhaustive;
    }
  }
}

function getMatrixDotClass(tone: SemanticTone): string {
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
 * 方案 B：轮次 × 阶段状态矩阵
 * - 柔彩底色 + 同色系边框；`interrupted` 虚线琥珀框；`unknown` 白底虚线框；`running` 脉冲圆点
 * - 选中态叠加深青实线边框、2px 强调环与浅色光晕
 * - 支持一键折叠/展开矩阵以最大化下方检验器视野
 */
export function StageMatrix({
  matrix,
  onSelectAttempt,
  onToggleCollapsed,
}: StageMatrixProps) {
  function handleCellClick(
    event: MouseEvent<HTMLAnchorElement>,
    cell: StageMatrixCellViewModel,
  ): void {
    if (!isPlainLeftClick(event)) return;
    if (cell.targetAttemptId === null) return;
    event.preventDefault();
    onSelectAttempt(cell.targetAttemptId);
  }

  return (
    <section
      aria-label="轮次与阶段状态矩阵"
      className="rounded-md border border-border-subtle bg-surface"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle px-3 py-2">
        <div className="flex items-center gap-2">
          <Grid2x2 aria-hidden="true" className="h-4 w-4 text-accent" />
          <h2 className="text-table font-semibold text-ink-primary">
            轮次 × 阶段状态矩阵
          </h2>
          <span className="text-meta text-ink-muted tabular-nums">
            {matrix.rows.length} 轮 · {matrix.columns.length} 阶段
          </span>
        </div>

        <button
          type="button"
          aria-expanded={!matrix.collapsed}
          onClick={onToggleCollapsed}
          className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2 py-1 text-meta font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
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

      {matrix.collapsed ? null : matrix.rows.length === 0 ||
        matrix.columns.length === 0 ? (
        <p className="px-4 py-6 text-center text-meta text-ink-muted">
          当前运行尚未记录阶段矩阵数据。
        </p>
      ) : (
        <div className="overflow-x-auto p-3">
          <table className="w-full border-separate border-spacing-1.5 text-left text-meta">
            <thead>
              <tr>
                <th
                  scope="col"
                  className="w-16 px-2 py-1 text-left font-medium text-ink-muted whitespace-nowrap"
                >
                  轮次
                </th>
                {matrix.columns.map((col) => (
                  <th
                    key={col.key}
                    scope="col"
                    title={col.description}
                    className="min-w-24 px-2 py-1 text-center font-medium text-ink-secondary whitespace-nowrap"
                  >
                    {col.shortLabel}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row) => (
                <tr key={row.round}>
                  <th
                    scope="row"
                    className="rounded-sm bg-surface-subtle px-2 py-1.5 font-mono text-meta font-semibold text-ink-secondary whitespace-nowrap tabular-nums"
                  >
                    {row.roundLabel}
                  </th>
                  {matrix.columns.map((col) => {
                    const cell = row.cells[col.key];
                    if (cell === undefined) {
                      return (
                        <td
                          key={col.key}
                          className="rounded-sm border border-border-subtle/70 bg-surface-subtle/50 px-2 py-1.5 text-center text-ink-muted"
                        >
                          <span aria-label="未执行">—</span>
                        </td>
                      );
                    }

                    const isRunning = cell.status === 'running';
                    const cellClasses = cn(
                      'flex h-9 w-full items-center justify-center gap-1.5 rounded-sm border px-2 py-1 text-meta font-medium transition-all whitespace-nowrap',
                      getMatrixCellClasses(
                        cell.status,
                        cell.statusPresentation.tone,
                      ),
                      cell.selected &&
                        'border-solid border-accent ring-2 ring-accent/30 shadow-[0_0_0_4px_var(--color-accent-ring)]',
                    );

                    const cellInner = (
                      <>
                        <span
                          aria-hidden="true"
                          data-pulse={isRunning ? 'true' : undefined}
                          className={cn(
                            'inline-block h-1.5 w-1.5 shrink-0 rounded-pill',
                            getMatrixDotClass(cell.statusPresentation.tone),
                            isRunning && 'animate-pulse',
                          )}
                        />
                        <span>{cell.statusPresentation.label}</span>
                        {cell.attemptCount > 1 ? (
                          <span className="rounded-xs bg-surface/70 px-1 font-mono text-micro tabular-nums">
                            ×{cell.attemptCount}
                          </span>
                        ) : null}
                      </>
                    );

                    return (
                      <td key={col.key} className="p-0">
                        {cell.href !== null && cell.targetAttemptId !== null ? (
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
                              handleCellClick(event, cell);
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
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
