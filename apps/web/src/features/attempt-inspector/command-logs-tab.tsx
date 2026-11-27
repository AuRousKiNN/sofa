import { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ChevronDown,
  Hash,
  Loader2,
  Play,
  Radio,
  RotateCw,
  Terminal,
  WrapText,
} from 'lucide-react';
import { EXPLICIT_UNKNOWN } from '../../domain';
import { cn, CopyButton, EmptyDiagnosticPanel, StatusPill } from '../../ui';
import type {
  AttemptInspectorCallbacks,
  CommandLogsTabViewModel,
} from './contracts';

export interface CommandLogsTabViewProps {
  readonly viewModel: CommandLogsTabViewModel;
  readonly callbacks: AttemptInspectorCallbacks['logs'];
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/**
 * Tab 4「命令日志」纯展示视图：
 * - 命令选择器（含命令名、退出码、耗时）、stdout/stderr 切换与失败时 stderr 高亮提醒
 * - 64 KiB 分块操作栏（加载下一段、加载至末尾、2 MiB 超限手动续读提示、Follow tail、重载、复制、行号/自动换行开关）
 * - 常驻已读字节偏移与 EOF 状态指示
 */
export function CommandLogsTabView({
  viewModel,
  callbacks,
}: CommandLogsTabViewProps) {
  const logContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!viewModel.followTail) return;
    const el = logContainerRef.current;
    if (el !== null) {
      el.scrollTop = el.scrollHeight;
    }
  }, [viewModel.followTail, viewModel.text, viewModel.offset]);

  if (viewModel.commands.length === 0) {
    return (
      <div data-testid="command-logs-viewer">
        <EmptyDiagnosticPanel
          kind="empty"
          title="暂无命令日志"
          description="当前阶段尝试未执行外部命令或未产生可观测日志文件。"
          compact
        />
      </div>
    );
  }

  const selectedCommand =
    viewModel.commands.find((cmd) => cmd.id === viewModel.selectedCommandId) ??
    null;
  const lines = viewModel.text.length > 0 ? viewModel.text.split('\n') : [];

  return (
    <div data-testid="command-logs-viewer" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-subtle bg-surface-subtle p-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <Terminal
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-ink-muted"
          />
          <select
            aria-label="选择命令"
            value={viewModel.selectedCommandId ?? ''}
            onChange={(event) => {
              const matched = viewModel.commands.find(
                (cmd) => cmd.id === event.target.value,
              );
              if (matched) {
                callbacks.onSelectCommand(matched.id);
              }
            }}
            className="min-w-[14rem] max-w-full rounded-sm border border-border-default bg-surface px-2.5 py-1 font-mono text-table text-ink-primary focus:border-accent"
          >
            {viewModel.commands.map((cmd) => {
              const exitText =
                cmd.exitCode !== null
                  ? `exit ${cmd.exitCode}`
                  : EXPLICIT_UNKNOWN;
              const probeTag = cmd.isProbe ? ' [探针]' : '';
              return (
                <option key={cmd.id} value={cmd.id}>
                  {`${cmd.label}${probeTag} · ${exitText} · ${cmd.durationLabel}`}
                </option>
              );
            })}
          </select>

          {selectedCommand !== null ? (
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill
                tone={selectedCommand.failed ? 'danger' : 'success'}
                label={
                  selectedCommand.exitCode !== null
                    ? `exit ${selectedCommand.exitCode}`
                    : selectedCommand.failed
                      ? '失败'
                      : '完成'
                }
                size="sm"
              />
              <span className="font-mono text-meta text-ink-secondary tabular-nums">
                {selectedCommand.durationLabel}
              </span>
            </div>
          ) : null}
        </div>

        <div
          role="group"
          aria-label="日志流切换"
          className="inline-flex shrink-0 overflow-hidden rounded-sm border border-border-default bg-surface"
        >
          <button
            type="button"
            aria-pressed={viewModel.stream === 'stdout'}
            onClick={() => callbacks.onSelectStream('stdout')}
            className={cn(
              'px-2.5 py-1 font-mono text-table font-medium transition-colors cursor-pointer',
              viewModel.stream === 'stdout'
                ? 'bg-accent-soft text-accent'
                : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
            )}
          >
            stdout
          </button>
          <button
            type="button"
            aria-pressed={viewModel.stream === 'stderr'}
            onClick={() => callbacks.onSelectStream('stderr')}
            className={cn(
              'border-l border-border-default px-2.5 py-1 font-mono text-table font-medium transition-colors cursor-pointer',
              viewModel.stream === 'stderr'
                ? 'bg-danger-bg text-danger-text'
                : viewModel.suggestStderr
                  ? 'bg-warning-bg text-warning-text hover:bg-warning-border/40'
                  : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
            )}
          >
            stderr
          </button>
        </div>
      </div>

      {selectedCommand !== null && selectedCommand.commandLine.length > 0 ? (
        <div className="flex items-center justify-between gap-2 rounded-sm border border-border-subtle bg-surface-inset px-3 py-1.5 font-mono text-meta text-ink-secondary">
          <code className="min-w-0 flex-1 truncate">
            {selectedCommand.commandLine}
          </code>
          <CopyButton
            text={selectedCommand.commandLine}
            ariaLabel="复制命令行"
            size="xs"
            iconOnly
          />
        </div>
      ) : null}

      {viewModel.suggestStderr ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-warning-border border-l-[3px] border-l-warning-solid bg-warning-bg px-3 py-2 text-table text-warning-text"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span>
              当前命令以非零状态退出，正查看 stdout，建议切换至 stderr
              排查报错。
            </span>
          </span>
          <button
            type="button"
            onClick={() => callbacks.onSelectStream('stderr')}
            className="rounded-sm border border-warning-border bg-surface px-2.5 py-1 text-meta font-semibold text-warning-text transition-colors hover:bg-surface-hover cursor-pointer"
          >
            切换至 stderr
          </button>
        </div>
      ) : null}

      {viewModel.hitBatchLimit ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-warning-border bg-warning-bg px-3 py-2 text-table text-warning-text"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span>
              单次批量加载已达 2 MiB 上限（已加载{' '}
              <span className="font-mono tabular-nums">
                {formatByteSize(viewModel.batchLoadedBytes)}
              </span>
              ），为避免阻塞浏览器已暂停，可手动继续读取。
            </span>
          </span>
          <button
            type="button"
            disabled={viewModel.loading}
            onClick={callbacks.onContinuePastLimit}
            className="inline-flex items-center gap-1 rounded-sm border border-warning-border bg-surface px-2.5 py-1 text-meta font-semibold text-warning-text transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            <Play aria-hidden="true" className="h-3 w-3" />
            <span>继续加载</span>
          </button>
        </div>
      ) : null}

      {viewModel.error !== null ? (
        <div
          role="alert"
          className="rounded-sm border border-danger-border border-l-[3px] border-l-danger-solid bg-danger-bg px-3 py-2 text-table text-danger-text"
        >
          日志读取失败：{viewModel.error}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-md border border-b-0 border-border-subtle bg-surface-subtle px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={viewModel.loading || viewModel.eof}
            onClick={callbacks.onLoadNextChunk}
            className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2 py-1 text-meta font-medium text-ink-primary transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
            <span>加载下一段</span>
          </button>

          <button
            type="button"
            disabled={viewModel.loading || viewModel.eof}
            onClick={callbacks.onLoadToEnd}
            className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2 py-1 text-meta font-medium text-ink-primary transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            <ArrowDownToLine aria-hidden="true" className="h-3.5 w-3.5" />
            <span>加载至末尾</span>
          </button>

          <button
            type="button"
            aria-pressed={viewModel.followTail}
            disabled={!viewModel.canFollowTail}
            onClick={callbacks.onToggleFollowTail}
            className={cn(
              'inline-flex items-center gap-1 rounded-sm border px-2 py-1 text-meta font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer',
              viewModel.followTail
                ? 'border-accent bg-accent-soft text-accent'
                : 'border-border-default bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
            )}
          >
            <Radio
              aria-hidden="true"
              className={cn(
                'h-3.5 w-3.5',
                viewModel.followTail && 'animate-pulse',
              )}
            />
            <span>Follow tail</span>
          </button>

          <button
            type="button"
            disabled={viewModel.loading}
            onClick={callbacks.onReload}
            className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2 py-1 text-meta font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            <RotateCw
              aria-hidden="true"
              className={cn('h-3.5 w-3.5', viewModel.loading && 'animate-spin')}
            />
            <span>重载</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={viewModel.showLineNumbers}
            onClick={callbacks.onToggleLineNumbers}
            className={cn(
              'inline-flex items-center gap-1 rounded-sm border px-2 py-1 text-meta font-medium transition-colors cursor-pointer',
              viewModel.showLineNumbers
                ? 'border-accent-border bg-accent-soft text-accent'
                : 'border-border-default bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
            )}
          >
            <Hash aria-hidden="true" className="h-3 w-3" />
            <span>行号</span>
          </button>

          <button
            type="button"
            aria-pressed={viewModel.wrapLines}
            onClick={callbacks.onToggleWrapLines}
            className={cn(
              'inline-flex items-center gap-1 rounded-sm border px-2 py-1 text-meta font-medium transition-colors cursor-pointer',
              viewModel.wrapLines
                ? 'border-accent-border bg-accent-soft text-accent'
                : 'border-border-default bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
            )}
          >
            <WrapText aria-hidden="true" className="h-3 w-3" />
            <span>自动换行</span>
          </button>

          <CopyButton
            text={viewModel.text}
            label="复制日志"
            ariaLabel="复制已加载日志内容"
            size="xs"
            disabled={viewModel.text.length === 0}
          />
        </div>
      </div>

      <div className="!mt-0 overflow-hidden rounded-b-md border border-border-subtle bg-surface-inset/70">
        <div
          ref={logContainerRef}
          data-testid="command-logs-scroll-container"
          className="max-h-[32rem] overflow-auto py-2 font-mono text-table leading-relaxed text-ink-primary"
        >
          {lines.length === 0 ? (
            <div className="px-3 py-6 text-center text-meta text-ink-muted">
              {viewModel.loading ? '正在读取日志…' : '当前流暂无输出内容'}
            </div>
          ) : (
            lines.map((line, idx) => (
              <div
                key={idx}
                className="flex items-start px-3 hover:bg-surface-hover/60"
              >
                {viewModel.showLineNumbers ? (
                  <span className="mr-3 inline-block w-10 shrink-0 text-right text-meta text-ink-muted tabular-nums select-none">
                    {idx + 1}
                  </span>
                ) : null}
                <span
                  className={cn(
                    'min-w-0 flex-1',
                    viewModel.wrapLines
                      ? 'whitespace-pre-wrap break-all'
                      : 'whitespace-pre',
                  )}
                >
                  {line}
                </span>
              </div>
            ))
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle bg-surface-subtle px-3 py-1.5 font-mono text-meta text-ink-secondary tabular-nums">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              已读偏移:{' '}
              <strong className="font-semibold text-ink-primary">
                {formatByteSize(viewModel.offset)}
              </strong>{' '}
              ({viewModel.offset} B)
            </span>
            <span>行数: {lines.length}</span>
          </div>

          <div className="flex items-center gap-2">
            {viewModel.loading ? (
              <span className="inline-flex items-center gap-1 text-accent">
                <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                <span>加载中</span>
              </span>
            ) : null}
            <span
              className={cn(
                'rounded-pill border px-2 py-0 text-micro font-medium',
                viewModel.eof
                  ? 'border-success-border bg-success-bg text-success-text'
                  : 'border-info-border bg-info-bg text-info-text',
              )}
            >
              {viewModel.eof ? 'EOF · 已读至末尾' : '仍有后续内容'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
