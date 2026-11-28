import { useEffect, useRef } from 'react';
import {
  AlertCircle,
  Bot,
  ChevronDown,
  ChevronRight,
  Search,
  Wrench,
} from 'lucide-react';
import { EXPLICIT_UNKNOWN, type EventFilterKind } from '../../domain';
import {
  cn,
  CopyButton,
  EmptyDiagnosticPanel,
  getToneBadgeClasses,
  JsonViewer,
  StatusPill,
} from '../../ui';
import type {
  AttemptInspectorCallbacks,
  EventItemViewModel,
  EventsTabViewModel,
} from './contracts';

export interface EventsTabViewProps {
  readonly viewModel: EventsTabViewModel;
  readonly callbacks: AttemptInspectorCallbacks['events'];
}

const FILTER_OPTIONS: ReadonlyArray<{
  readonly kind: EventFilterKind;
  readonly label: string;
}> = [
  { kind: 'all', label: '全部' },
  { kind: 'tool', label: '工具' },
  { kind: 'collaboration', label: '协作' },
  { kind: 'failed', label: '仅失败' },
];

function EventAccordionRow({
  item,
  highlighted,
  onToggle,
  rowRef,
}: {
  readonly item: EventItemViewModel;
  readonly highlighted: boolean;
  readonly onToggle: (rowKey: string) => void;
  readonly rowRef: (el: HTMLLIElement | null) => void;
}) {
  const isRunning = item.phase === 'started' && !item.failed;

  return (
    <li
      ref={rowRef}
      data-event-row={item.rowKey}
      data-event-failed={item.failed ? 'true' : 'false'}
      data-event-kind={item.kind}
      className={cn(
        'overflow-hidden rounded-cell border transition-colors',
        item.failed
          ? 'border-danger-alert-border border-l-[3px] border-l-danger-solid bg-danger-soft'
          : 'border-border-subtle bg-surface-muted',
        highlighted && 'ring-2 ring-accent/40 border-accent',
      )}
    >
      <button
        type="button"
        aria-expanded={item.expanded}
        onClick={() => onToggle(item.rowKey)}
        className={cn(
          'flex w-full items-center gap-2 px-3 py-2 text-left transition-colors cursor-pointer',
          item.failed
            ? 'bg-danger-soft hover:bg-danger-pill-bg/60'
            : 'hover:bg-surface-hover-strong/60',
        )}
      >
        <span className="shrink-0 text-ink-muted">
          {item.expanded ? (
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
          )}
        </span>

        {isRunning ? (
          <span
            aria-label="运行中"
            data-pulse="true"
            className="inline-block h-2 w-2 shrink-0 animate-pulse rounded-pill bg-info-solid"
          />
        ) : item.kind === 'collaboration' ? (
          <Bot
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-accent"
          />
        ) : (
          <Wrench
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-ink-muted"
          />
        )}

        <span
          className={cn(
            'shrink-0 rounded-xs border px-1.5 py-0 font-mono text-micro font-bold',
            item.failed
              ? getToneBadgeClasses('danger')
              : 'border-border-muted bg-surface text-accent',
          )}
        >
          {item.badgeText}
        </span>

        <span className="min-w-0 flex-1 truncate font-mono text-table text-ink-primary">
          {item.previewText}
        </span>

        {isRunning ? (
          <StatusPill status="running" size="sm" showDot={false} />
        ) : null}

        <span className="shrink-0 font-mono text-meta text-ink-muted tabular-nums">
          {item.durationLabel}
        </span>
      </button>

      {item.expanded ? (
        <div className="space-y-3 border-t border-border-subtle bg-surface-subtle/60 px-3.5 py-3 text-table">
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-meta font-semibold text-ink-secondary">
                  调用参数 / 输入
                </span>
                <CopyButton
                  text={item.formattedArguments}
                  label="复制"
                  ariaLabel="复制事件参数"
                  size="xs"
                />
              </div>
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-sm border border-border-subtle bg-surface-inset p-2.5 font-mono text-meta text-ink-primary">
                {item.formattedArguments}
              </pre>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-meta font-semibold text-ink-secondary">
                  结果摘要
                </span>
                {item.resultSummary !== null &&
                item.resultSummary.length > 0 ? (
                  <CopyButton
                    text={item.resultSummary}
                    label="复制"
                    ariaLabel="复制结果摘要"
                    size="xs"
                  />
                ) : null}
              </div>
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border-subtle bg-surface-inset p-2.5 font-mono text-meta text-ink-primary">
                {item.resultSummary ?? EXPLICIT_UNKNOWN}
              </pre>
            </div>
          </div>

          <dl className="flex flex-wrap gap-x-4 gap-y-1 rounded-sm border border-border-subtle bg-surface px-3 py-2 font-mono text-meta text-ink-secondary">
            <div>
              <dt className="inline text-ink-muted">name: </dt>
              <dd className="inline text-ink-primary">{item.name}</dd>
            </div>
            <div>
              <dt className="inline text-ink-muted">phase: </dt>
              <dd className="inline text-ink-primary">{item.phase}</dd>
            </div>
            <div>
              <dt className="inline text-ink-muted">status: </dt>
              <dd className="inline text-ink-primary">
                {item.status ?? EXPLICIT_UNKNOWN}
              </dd>
            </div>
            <div>
              <dt className="inline text-ink-muted">exitCode: </dt>
              <dd className="inline tabular-nums text-ink-primary">
                {item.exitCode !== null ? item.exitCode : EXPLICIT_UNKNOWN}
              </dd>
            </div>
            <div>
              <dt className="inline text-ink-muted">observedAt: </dt>
              <dd className="inline tabular-nums text-ink-primary">
                {item.observedTimeLabel}
              </dd>
            </div>
            {item.itemId !== null ? (
              <div>
                <dt className="inline text-ink-muted">itemId: </dt>
                <dd className="inline text-ink-primary">{item.itemId}</dd>
              </div>
            ) : null}
            {item.threadId !== null ? (
              <div>
                <dt className="inline text-ink-muted">threadId: </dt>
                <dd className="inline text-ink-primary">{item.threadId}</dd>
              </div>
            ) : null}
            {item.turnId !== null ? (
              <div>
                <dt className="inline text-ink-muted">turnId: </dt>
                <dd className="inline text-ink-primary">{item.turnId}</dd>
              </div>
            ) : null}
            {item.subagentAction !== null ? (
              <div>
                <dt className="inline text-ink-muted">action: </dt>
                <dd className="inline text-ink-primary">
                  {item.subagentAction}
                </dd>
              </div>
            ) : null}
            <div>
              <dt className="inline text-ink-muted">eventId: </dt>
              <dd className="inline tabular-nums text-ink-primary">
                {item.latestEventId !== item.id
                  ? `${item.id} → ${item.latestEventId}`
                  : String(item.id)}
              </dd>
            </div>
          </dl>

          <details className="rounded-sm border border-border-subtle bg-surface">
            <summary className="cursor-pointer px-3 py-1.5 text-meta font-medium text-ink-secondary select-none hover:bg-surface-subtle">
              原始事件 JSON（按需展开）
            </summary>
            <div className="border-t border-border-subtle p-2">
              <JsonViewer
                formatted={item.rawJson}
                showJumpBar={false}
                maxHeightClassName="max-h-64"
              />
            </div>
          </details>
        </div>
      ) : null}
    </li>
  );
}

/**
 * Tab 2「事件流」纯展示视图：
 * - 展示按 itemId 合并的工具行（进行中脉冲 / 完成后单行）与子代理协作行
 * - 类型/仅失败筛选胶囊、关键词检索、跳至首个失败与原地手风琴展开
 */
export function EventsTabView({ viewModel, callbacks }: EventsTabViewProps) {
  const rowRefs = useRef<Map<string, HTMLElement>>(new Map());

  useEffect(() => {
    if (viewModel.highlightedRowKey === null) return;
    const el = rowRefs.current.get(viewModel.highlightedRowKey);
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [viewModel.highlightedRowKey]);

  if (viewModel.totalMergedCount === 0) {
    return (
      <EmptyDiagnosticPanel
        kind="empty"
        title="暂无事件记录"
        description="当前阶段尝试尚未产生工具调用或子代理协作事件。"
        compact
      />
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="事件类型筛选"
        >
          {FILTER_OPTIONS.map((option) => {
            const count = viewModel.counts[option.kind];
            const active = viewModel.filter === option.kind;
            return (
              <button
                key={option.kind}
                type="button"
                aria-pressed={active}
                onClick={() => callbacks.onChangeFilter(option.kind)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 text-meta font-semibold transition-colors cursor-pointer',
                  active
                    ? option.kind === 'failed'
                      ? 'border-danger-alert-border bg-danger-pill-bg text-danger-text'
                      : 'border-accent bg-accent text-surface'
                    : 'border-border-default bg-surface-muted text-ink-primary hover:bg-surface-hover-strong',
                )}
              >
                <span>{option.label}</span>
                <span className="font-mono text-micro tabular-nums">
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
            />
            <input
              type="search"
              value={viewModel.q}
              onChange={(event) => callbacks.onChangeQuery(event.target.value)}
              placeholder="搜索工具、参数或结果…"
              aria-label="搜索事件流"
              className="w-56 rounded-sm border border-border-default bg-surface py-1 pr-2.5 pl-8 text-table text-ink-primary placeholder:text-ink-muted focus:border-accent"
            />
          </div>

          {viewModel.firstFailedRowKey !== null ? (
            <button
              type="button"
              onClick={callbacks.onJumpToFirstFailed}
              className="inline-flex items-center gap-1 rounded-sm border border-danger-border bg-danger-bg px-2.5 py-1 text-table font-medium text-danger-text transition-colors hover:bg-danger-border/30 cursor-pointer"
            >
              <AlertCircle aria-hidden="true" className="h-3.5 w-3.5" />
              <span>跳至首个失败</span>
            </button>
          ) : null}
        </div>
      </div>

      {viewModel.items.length === 0 ? (
        <EmptyDiagnosticPanel
          kind="empty-filter"
          title="无匹配事件"
          description="当前筛选条件或关键词未命中任何工具或协作事件。"
          compact
          actions={[
            {
              kind: 'button',
              label: '重置筛选',
              onClick: callbacks.onResetFilters,
            },
          ]}
        />
      ) : (
        <ul className="space-y-1.5">
          {viewModel.items.map((item) => (
            <EventAccordionRow
              key={item.rowKey}
              item={item}
              highlighted={viewModel.highlightedRowKey === item.rowKey}
              onToggle={callbacks.onToggleExpanded}
              rowRef={(el) => {
                if (el !== null) {
                  rowRefs.current.set(item.rowKey, el);
                } else {
                  rowRefs.current.delete(item.rowKey);
                }
              }}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
