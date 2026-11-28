import {
  ExternalLink,
  GitCommitHorizontal,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { IssueReference } from '../../api';
import { EXPLICIT_UNKNOWN } from '../../domain';
import {
  cn,
  CollapsibleCard,
  CopyButton,
  MarkdownView,
  StatusPill,
} from '../../ui';
import type { OutputTabViewModel, ReviewAxisViewModel } from './contracts';

type ReviewerOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'reviewer' }
>;
type RetroOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'retro' }
>;
type BuilderOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'builder' }
>;
type PlannerOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'planner' }
>;
type DecomposerOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'decomposer' }
>;
type ScoutOutputViewModel = Extract<
  OutputTabViewModel,
  { readonly kind: 'scout' }
>;

function IssueLink({ issue }: { readonly issue: IssueReference }) {
  return (
    <a
      href={issue.url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1.5 font-medium text-accent underline decoration-accent-border underline-offset-2 transition-colors hover:text-accent-hover"
    >
      <span className="break-words">{issue.title || issue.url}</span>
      <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
    </a>
  );
}

function ReviewAxisCard({
  axis,
  onToggleReport,
}: {
  readonly axis: ReviewAxisViewModel;
  readonly onToggleReport: (axisKey: 'standards' | 'spec') => void;
}) {
  const hasBlocking = axis.blockingCount > 0;

  return (
    <section
      className={cn(
        'rounded-cell border bg-surface p-3.5 space-y-3',
        hasBlocking
          ? 'border-danger-alert-border border-l-[3px] border-l-danger-solid'
          : 'border-border-default',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-table font-bold tracking-[0.03em] text-ink-primary">
            {axis.label}
          </h3>
          {hasBlocking ? (
            <StatusPill
              tone="danger"
              label={`${axis.blockingCount} 项阻塞`}
              size="sm"
            />
          ) : (
            <StatusPill tone="success" label="无阻塞发现" size="sm" />
          )}
        </div>
        <span className="font-mono text-meta text-ink-muted tabular-nums">
          共 {axis.findings.length} 项发现
        </span>
      </div>

      {axis.summary.trim().length > 0 ? (
        <p className="text-body text-ink-secondary">{axis.summary}</p>
      ) : null}

      {axis.findings.length > 0 ? (
        <ul className="space-y-2">
          {axis.findings.map((item, idx) => (
            <li
              key={`${idx}-${item.finding.slice(0, 32)}`}
              className={cn(
                'rounded-cell border p-2.5 text-table',
                item.blocking
                  ? 'border-border-default border-l-[3px] border-l-danger-solid bg-danger-soft'
                  : 'border-border-default bg-surface-muted',
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium text-ink-primary">{item.finding}</p>
                {item.blocking ? (
                  <span className="shrink-0 rounded-pill border border-danger-border bg-danger-bg px-1.5 py-0 text-micro font-medium text-danger-text">
                    阻塞
                  </span>
                ) : (
                  <span className="shrink-0 rounded-pill border border-border-default bg-surface px-1.5 py-0 text-micro text-ink-muted">
                    建议
                  </span>
                )}
              </div>
              {item.evidence.length > 0 ? (
                <ul className="mt-1.5 space-y-1 pl-4 list-disc text-meta text-ink-secondary">
                  {item.evidence.map((ev, evIdx) => (
                    <li
                      key={`${evIdx}-${ev.slice(0, 24)}`}
                      className="font-mono break-all"
                    >
                      {ev}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {axis.report.trim().length > 0 ? (
        <CollapsibleCard
          title={`${axis.label} 详细审查报告`}
          subtitle="Markdown"
          open={axis.reportExpanded}
          onOpenChange={() => onToggleReport(axis.key)}
          actions={
            <CopyButton
              text={axis.report}
              label="复制报告"
              ariaLabel={`复制 ${axis.label} 审查报告`}
              size="xs"
            />
          }
        >
          <MarkdownView content={axis.report} emptyText="暂无详细报告" />
        </CollapsibleCard>
      ) : null}
    </section>
  );
}

export function ReviewerOutputCard({
  viewModel,
  onToggleReviewReport,
}: {
  readonly viewModel: ReviewerOutputViewModel;
  readonly onToggleReviewReport: (axisKey: 'standards' | 'spec') => void;
}) {
  return (
    <div className="space-y-4">
      <div
        className={cn(
          'rounded-cell border p-3.5',
          viewModel.approved
            ? 'border-success-border bg-success-bg'
            : 'border-danger-alert-border border-l-[3px] border-l-danger-solid bg-danger-soft',
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill
            tone={viewModel.statusTone}
            label={viewModel.statusLabel}
          />
          <span className="text-body font-semibold text-ink-primary">
            {viewModel.approved ? '双维度审查通过' : '双维度审查未通过'}
          </span>
        </div>
        {viewModel.summary.trim().length > 0 ? (
          <p className="mt-2 text-body text-ink-primary">{viewModel.summary}</p>
        ) : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ReviewAxisCard
          axis={viewModel.standards}
          onToggleReport={onToggleReviewReport}
        />
        <ReviewAxisCard
          axis={viewModel.spec}
          onToggleReport={onToggleReviewReport}
        />
      </div>
    </div>
  );
}

export function RetroOutputCard({
  viewModel,
  onToggleRetroReport,
}: {
  readonly viewModel: RetroOutputViewModel;
  readonly onToggleRetroReport: () => void;
}) {
  return (
    <CollapsibleCard
      title="复盘报告（Retro）"
      subtitle="Markdown"
      open={viewModel.reportExpanded}
      onOpenChange={onToggleRetroReport}
      actions={
        viewModel.report.trim().length > 0 ? (
          <CopyButton
            text={viewModel.report}
            label="复制报告"
            ariaLabel="复制复盘报告"
            size="xs"
          />
        ) : undefined
      }
    >
      <MarkdownView content={viewModel.report} emptyText="暂无复盘报告" />
    </CollapsibleCard>
  );
}

export function BuilderOutputCard({
  viewModel,
}: {
  readonly viewModel: BuilderOutputViewModel;
}) {
  return (
    <div className="space-y-4">
      <section className="rounded-cell border border-border-default bg-surface p-3.5 space-y-2">
        <h3 className="text-table font-bold tracking-[0.03em] text-ink-primary">
          构建摘要
        </h3>
        <p className="text-body text-ink-secondary">
          {viewModel.summary || EXPLICIT_UNKNOWN}
        </p>
      </section>

      {viewModel.commitMessage.trim().length > 0 ? (
        <section className="rounded-cell border border-border-default bg-surface p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="inline-flex items-center gap-1.5 text-table font-bold tracking-[0.03em] text-ink-primary">
              <GitCommitHorizontal
                aria-hidden="true"
                className="h-4 w-4 text-ink-muted"
              />
              <span>提交信息</span>
            </h3>
            <CopyButton
              text={viewModel.commitMessage}
              label="复制"
              ariaLabel="复制提交信息"
              size="xs"
            />
          </div>
          <pre className="overflow-x-auto whitespace-pre-wrap rounded-sm border border-border-muted bg-surface-muted p-2.5 font-mono text-table text-ink-primary">
            {viewModel.commitMessage}
          </pre>
        </section>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-cell border border-border-default bg-surface p-3.5 space-y-2">
          <h3 className="text-table font-bold tracking-[0.03em] text-ink-primary">
            范围扩展 ({viewModel.scopeExtensions.length})
          </h3>
          {viewModel.scopeExtensions.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5 text-table text-ink-secondary">
              {viewModel.scopeExtensions.map((item, idx) => (
                <li key={`${idx}-${item.slice(0, 24)}`}>{item}</li>
              ))}
            </ul>
          ) : (
            <p className="text-table text-ink-muted">无范围扩展</p>
          )}
        </section>

        <section className="rounded-cell border border-border-default bg-surface p-3.5 space-y-2">
          <h3 className="text-table font-bold tracking-[0.03em] text-ink-primary">
            遗留问题 ({viewModel.remainingIssues.length})
          </h3>
          {viewModel.remainingIssues.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5 text-table text-ink-secondary">
              {viewModel.remainingIssues.map((item, idx) => (
                <li key={`${idx}-${item.slice(0, 24)}`}>{item}</li>
              ))}
            </ul>
          ) : (
            <p className="text-table text-ink-muted">无遗留问题</p>
          )}
        </section>
      </div>

      <section
        className={cn(
          'rounded-cell border p-3.5 space-y-2.5',
          viewModel.hasViolations
            ? 'border-danger-alert-border border-l-[3px] border-l-danger-solid bg-danger-soft'
            : 'border-border-default bg-surface',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="inline-flex items-center gap-1.5 text-body font-semibold text-ink-primary">
            {viewModel.hasViolations ? (
              <ShieldAlert
                aria-hidden="true"
                className="h-4 w-4 text-danger-solid"
              />
            ) : (
              <ShieldCheck
                aria-hidden="true"
                className="h-4 w-4 text-success-solid"
              />
            )}
            <span>文件保护清单核验</span>
          </h3>
          <StatusPill
            tone={
              viewModel.hasViolations
                ? 'danger'
                : viewModel.protectionChecked
                  ? 'success'
                  : 'neutral'
            }
            label={
              viewModel.hasViolations
                ? `发现 ${viewModel.violations.length} 项违规`
                : viewModel.protectionChecked
                  ? '已核验通过'
                  : '未启用或未核验'
            }
            size="sm"
          />
        </div>

        {viewModel.violations.length > 0 ? (
          <ul className="space-y-2">
            {viewModel.violations.map((v, idx) => (
              <li
                key={`${idx}-${v.path}`}
                className="rounded-sm border border-danger-border bg-surface p-2.5 text-table space-y-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <code className="font-mono font-semibold text-danger-text break-all">
                    {v.path}
                  </code>
                  <span
                    className={cn(
                      'rounded-pill border px-2 py-0 text-micro font-medium',
                      v.restored
                        ? 'border-warning-border bg-warning-bg text-warning-text'
                        : 'border-danger-border bg-danger-bg text-danger-text',
                    )}
                  >
                    {v.restored ? '已恢复' : '未恢复'}
                  </span>
                </div>
                {v.changedPaths.length > 0 ? (
                  <div className="font-mono text-meta text-ink-secondary">
                    改动路径: {v.changedPaths.join(', ')}
                  </div>
                ) : null}
                {v.error !== null ? (
                  <div className="font-mono text-meta text-danger-text">
                    错误: {v.error}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}

export function PlannerOutputCard({
  viewModel,
}: {
  readonly viewModel: PlannerOutputViewModel;
}) {
  return (
    <div className="space-y-3 rounded-md border border-border-subtle bg-surface p-3.5">
      <h3 className="text-body font-semibold text-ink-primary">规划产出</h3>
      <p className="text-body text-ink-secondary">
        {viewModel.summary || EXPLICIT_UNKNOWN}
      </p>
      <div className="rounded-sm border border-border-subtle bg-surface-subtle p-2.5 text-table">
        <span className="mr-2 text-meta text-ink-muted">目标 Issue:</span>
        <IssueLink issue={viewModel.issue} />
      </div>
    </div>
  );
}

export function DecomposerOutputCard({
  viewModel,
}: {
  readonly viewModel: DecomposerOutputViewModel;
}) {
  return (
    <div className="space-y-3">
      <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-1.5">
        <h3 className="text-body font-semibold text-ink-primary">拆解摘要</h3>
        <p className="text-body text-ink-secondary">
          {viewModel.summary || EXPLICIT_UNKNOWN}
        </p>
      </section>

      <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-2.5">
        <h3 className="text-body font-semibold text-ink-primary">
          拆解子任务 ({viewModel.tasks.length})
        </h3>
        {viewModel.tasks.length > 0 ? (
          <ul className="space-y-2">
            {viewModel.tasks.map((task, idx) => (
              <li
                key={`${idx}-${task.issue.url}`}
                className="rounded-sm border border-border-subtle bg-surface-subtle p-2.5 text-table space-y-1"
              >
                <IssueLink issue={task.issue} />
                <div className="flex flex-wrap items-center gap-3 text-meta text-ink-secondary">
                  {task.parent !== null ? (
                    <span>
                      父任务:{' '}
                      <code className="font-mono text-ink-primary">
                        {task.parent}
                      </code>
                    </span>
                  ) : null}
                  {task.blockedBy.length > 0 ? (
                    <span>
                      阻塞依赖:{' '}
                      <code className="font-mono text-ink-primary">
                        {task.blockedBy.join(', ')}
                      </code>
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-table text-ink-muted">暂无拆解任务</p>
        )}
      </section>
    </div>
  );
}

export function ScoutOutputCard({
  viewModel,
}: {
  readonly viewModel: ScoutOutputViewModel;
}) {
  return (
    <div className="space-y-3">
      <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-1.5">
        <h3 className="text-body font-semibold text-ink-primary">调查摘要</h3>
        <p className="text-body text-ink-secondary">
          {viewModel.summary || EXPLICIT_UNKNOWN}
        </p>
      </section>

      <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-2.5">
        <h3 className="text-body font-semibold text-ink-primary">
          调查发现 ({viewModel.findings.length})
        </h3>
        {viewModel.findings.length > 0 ? (
          <ul className="space-y-2">
            {viewModel.findings.map((item, idx) => (
              <li
                key={`${idx}-${item.finding.slice(0, 24)}`}
                className="rounded-sm border border-border-subtle bg-surface-subtle p-2.5 text-table space-y-1.5"
              >
                <p className="font-medium text-ink-primary">{item.finding}</p>
                {item.evidence.length > 0 ? (
                  <ul className="list-disc space-y-0.5 pl-4 font-mono text-meta text-ink-secondary">
                    {item.evidence.map((ev, evIdx) => (
                      <li key={`${evIdx}-${ev.slice(0, 24)}`}>{ev}</li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-table text-ink-muted">暂无调查发现</p>
        )}
      </section>
    </div>
  );
}
