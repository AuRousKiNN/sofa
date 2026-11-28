import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileCode2,
  GitCommitHorizontal,
  Terminal,
} from 'lucide-react';
import type { CommandId } from '../../api';
import { EXPLICIT_UNKNOWN } from '../../domain';
import { cn, CopyButton, StatusPill } from '../../ui';
import type { InspectorTabId, OutputTabViewModel } from './contracts';

type QualityOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'quality' }
>;
type ImplementationCommitOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'implementation-commit' }
>;
type ReviewBaseOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'review-base' }
>;
type AcceptanceOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'acceptance' }
>;
type RunningEmptyOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'running-empty' }
>;
type UnknownResultOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'unknown-result' }
>;

export function QualityOutputCard({
  viewModel,
  onJumpToCommandLog,
}: {
  readonly viewModel: QualityOutputViewModel;
  readonly onJumpToCommandLog: (commandId: CommandId) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-cell border border-border-default bg-surface-muted px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill
            tone={viewModel.statusTone}
            label={viewModel.statusLabel}
          />
          <span className="text-table font-bold tracking-[0.03em] text-ink-primary">
            质量门禁检查 ({viewModel.checks.length})
          </span>
          {viewModel.simulated ? (
            <span className="rounded-pill bg-warning-pill-bg px-2 py-0.5 text-micro font-semibold text-warning-text">
              模拟结果
            </span>
          ) : null}
        </div>
        {viewModel.evidence !== null ? (
          <span className="text-meta text-ink-secondary">
            {viewModel.evidence}
          </span>
        ) : null}
      </div>

      {viewModel.checks.length > 0 ? (
        <ul className="space-y-2">
          {viewModel.checks.map((check, idx) => {
            const commandId: CommandId | null = check.commandId;
            return (
              <li
                key={`${idx}-${check.name}`}
                className={cn(
                  'rounded-cell border p-3 text-table',
                  check.passed === false
                    ? 'border-danger-alert-border bg-danger-soft'
                    : 'border-border-default bg-surface-muted',
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-ink-primary">
                      {check.name}
                    </span>
                    <StatusPill
                      tone={check.statusTone}
                      label={check.statusLabel}
                      size="sm"
                    />
                    <span className="font-mono text-meta text-ink-secondary tabular-nums">
                      exit:{' '}
                      {check.exitCode !== null
                        ? check.exitCode
                        : EXPLICIT_UNKNOWN}
                    </span>
                    {!check.exitObserved ? (
                      <span className="inline-flex items-center gap-1 rounded-pill border border-warning-border bg-warning-bg px-2 py-0 text-micro font-medium text-warning-text">
                        <AlertTriangle aria-hidden="true" className="h-3 w-3" />
                        <span>退出码未观测</span>
                      </span>
                    ) : null}
                    {!check.outputComplete ? (
                      <span className="inline-flex items-center gap-1 rounded-pill border border-warning-border bg-warning-bg px-2 py-0 text-micro font-medium text-warning-text">
                        <AlertTriangle aria-hidden="true" className="h-3 w-3" />
                        <span>输出不完整</span>
                      </span>
                    ) : null}
                  </div>

                  {commandId !== null ? (
                    <button
                      type="button"
                      onClick={() => onJumpToCommandLog(commandId)}
                      className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2 py-1 text-meta font-medium text-accent transition-colors hover:border-accent-border hover:bg-accent-soft cursor-pointer"
                    >
                      <Terminal aria-hidden="true" className="h-3 w-3" />
                      <span>查看命令日志</span>
                    </button>
                  ) : null}
                </div>
                {check.error !== null ? (
                  <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-meta text-danger-text">
                    {check.error}
                  </pre>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-table text-ink-muted">无质量检查项记录</p>
      )}
    </div>
  );
}

export function ImplementationCommitOutputCard({
  viewModel,
}: {
  readonly viewModel: ImplementationCommitOutputViewModel;
}) {
  return (
    <section className="rounded-cell border border-border-default bg-surface p-3.5 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <GitCommitHorizontal
          aria-hidden="true"
          className="h-4 w-4 text-ink-muted"
        />
        <h3 className="text-table font-bold tracking-[0.03em] text-ink-primary">
          实现提交
        </h3>
        <StatusPill
          tone={viewModel.status === 'committed' ? 'success' : 'neutral'}
          label={viewModel.statusLabel}
          size="sm"
        />
        {viewModel.commitSha !== null && viewModel.shortCommitSha !== null ? (
          <span className="inline-flex items-center gap-1 font-mono text-meta text-ink-secondary">
            <code
              title={viewModel.commitSha}
              className="font-semibold text-ink-primary"
            >
              {viewModel.shortCommitSha}
            </code>
            <CopyButton
              text={viewModel.commitSha}
              ariaLabel="复制提交 SHA"
              size="xs"
              iconOnly
            />
          </span>
        ) : null}
      </div>

      {viewModel.files.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-meta font-semibold text-ink-secondary">
            涉及文件 ({viewModel.files.length})
          </div>
          <ul className="flex max-h-60 flex-wrap gap-1.5 overflow-y-auto">
            {viewModel.files.map((file) => (
              <li
                key={file}
                className="inline-flex items-center gap-1.5 rounded-[5px] border border-border-default bg-surface-muted px-2 py-[3px] font-mono text-meta text-ink-primary break-all"
              >
                <FileCode2
                  aria-hidden="true"
                  className="h-3 w-3 shrink-0 text-ink-muted"
                />
                <span>{file}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-table text-ink-muted">无变更文件记录</p>
      )}
    </section>
  );
}

export function ReviewBaseOutputCard({
  viewModel,
}: {
  readonly viewModel: ReviewBaseOutputViewModel;
}) {
  return (
    <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-2">
      <h3 className="text-body font-semibold text-ink-primary">
        审查基准提交（reviewBase）
      </h3>
      <div className="flex flex-wrap items-center gap-2 rounded-sm border border-border-subtle bg-surface-inset px-3 py-2 font-mono text-table">
        <span className="font-semibold text-accent">{viewModel.shortSha}</span>
        <span className="text-meta text-ink-secondary break-all">
          {viewModel.sha}
        </span>
        <CopyButton
          text={viewModel.sha}
          label="复制 SHA"
          ariaLabel="复制审查基准 SHA"
          size="xs"
        />
      </div>
    </section>
  );
}

export function AcceptanceOutputCard({
  viewModel,
}: {
  readonly viewModel: AcceptanceOutputViewModel;
}) {
  return (
    <section className="rounded-md border border-border-subtle bg-surface p-3.5 flex flex-wrap items-center gap-2.5">
      <CheckCircle2
        aria-hidden="true"
        className={cn(
          'h-4 w-4',
          viewModel.acceptance === 'passed'
            ? 'text-success-solid'
            : 'text-danger-solid',
        )}
      />
      <h3 className="text-body font-semibold text-ink-primary">实现验收</h3>
      <StatusPill tone={viewModel.statusTone} label={viewModel.statusLabel} />
      {viewModel.simulated ? (
        <span className="rounded-pill border border-warning-border bg-warning-bg px-2 py-0.5 text-micro font-medium text-warning-text">
          模拟结果
        </span>
      ) : null}
    </section>
  );
}

export function RunningEmptyOutputCard({
  viewModel,
  onSelectTab,
}: {
  readonly viewModel: RunningEmptyOutputViewModel;
  readonly onSelectTab: (tab: InspectorTabId) => void;
}) {
  return (
    <section className="rounded-md border border-info-border bg-info-bg/40 p-4 space-y-2.5">
      <div className="flex items-center gap-2">
        <StatusPill status="running" size="sm" />
        <h3 className="text-body font-semibold text-ink-primary">
          阶段正在执行中，尚未产出结构化结果
        </h3>
      </div>
      <p className="text-table text-ink-secondary">
        可先切换至事件流或命令日志实时追踪执行过程。
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {viewModel.canNavigateToEvents ? (
          <button
            type="button"
            onClick={() => onSelectTab('events')}
            className="inline-flex items-center gap-1 rounded-sm border border-accent bg-accent px-3 py-1.5 text-table font-medium text-surface transition-colors hover:bg-accent-hover cursor-pointer"
          >
            <span>查看事件流</span>
            <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        ) : null}
        {viewModel.canNavigateToLogs ? (
          <button
            type="button"
            onClick={() => onSelectTab('logs')}
            className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-3 py-1.5 text-table font-medium text-ink-primary transition-colors hover:bg-surface-hover cursor-pointer"
          >
            <span>查看命令日志</span>
            <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
    </section>
  );
}

export function UnknownResultOutputCard({
  viewModel,
  onSelectTab,
}: {
  readonly viewModel: UnknownResultOutputViewModel;
  readonly onSelectTab: (tab: InspectorTabId) => void;
}) {
  return (
    <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-body font-semibold text-ink-primary">
          产出键值摘要
        </h3>
        <button
          type="button"
          onClick={() => onSelectTab('json')}
          className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2.5 py-1 text-meta font-medium text-accent transition-colors hover:border-accent-border hover:bg-accent-soft cursor-pointer"
        >
          <span>查看原始 JSON</span>
          <ArrowRight aria-hidden="true" className="h-3 w-3" />
        </button>
      </div>
      {viewModel.isEmpty || viewModel.entries.length === 0 ? (
        <p className="text-table text-ink-muted">当前阶段无结构化产出。</p>
      ) : (
        <div className="overflow-x-auto rounded-sm border border-border-subtle">
          <table className="w-full border-collapse text-left text-table">
            <thead className="border-b border-border-default bg-surface-subtle text-ink-secondary">
              <tr>
                <th className="px-3 py-1.5 font-semibold">字段</th>
                <th className="px-3 py-1.5 font-semibold">值预览</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {viewModel.entries.map((entry) => (
                <tr key={entry.key}>
                  <td className="px-3 py-1.5 font-mono text-meta font-medium text-accent whitespace-nowrap">
                    {entry.key}
                  </td>
                  <td className="px-3 py-1.5 font-mono text-meta text-ink-primary break-all">
                    {entry.valuePreview}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
