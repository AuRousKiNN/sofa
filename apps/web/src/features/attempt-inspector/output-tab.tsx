import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FileCode2,
  GitCommitHorizontal,
  Link2,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type { AttemptId, CommandId, IssueReference } from '../../api';
import { EXPLICIT_UNKNOWN } from '../../domain';
import {
  cn,
  CollapsibleCard,
  CopyButton,
  MarkdownView,
  StatusPill,
} from '../../ui';
import type {
  AttemptInspectorCallbacks,
  InspectorTabId,
  OutputTabViewModel,
  ReviewAxisViewModel,
  RoundGateStageViewModel,
} from './contracts';

export interface OutputTabViewProps {
  readonly viewModel: OutputTabViewModel;
  readonly callbacks: AttemptInspectorCallbacks['output'];
  readonly onSelectTab: (tab: InspectorTabId) => void;
}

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
        'rounded-md border bg-surface p-3.5 space-y-3',
        hasBlocking
          ? 'border-danger-border border-l-[3px] border-l-danger-solid'
          : 'border-border-subtle',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-body font-semibold text-ink-primary">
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
                'rounded-sm border p-2.5 text-table',
                item.blocking
                  ? 'border-danger-border border-l-[3px] border-l-danger-solid bg-danger-bg/40'
                  : 'border-border-subtle bg-surface-subtle',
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

      <CollapsibleCard
        title={`${axis.label} 详细审查报告`}
        subtitle="Markdown"
        open={axis.reportExpanded}
        onOpenChange={() => onToggleReport(axis.key)}
        actions={
          axis.report.trim().length > 0 ? (
            <CopyButton
              text={axis.report}
              label="复制报告"
              ariaLabel={`复制 ${axis.label} 审查报告`}
              size="xs"
            />
          ) : undefined
        }
      >
        <MarkdownView content={axis.report} emptyText="暂无详细报告" />
      </CollapsibleCard>
    </section>
  );
}

function GateStagesStrip({
  gateStages,
  onSelectGateAttempt,
}: {
  readonly gateStages: readonly RoundGateStageViewModel[];
  readonly onSelectGateAttempt: (attemptId: AttemptId) => void;
}) {
  if (gateStages.length === 0) return null;

  return (
    <section
      aria-label="同轮门禁阶段关联"
      className="rounded-md border border-border-subtle bg-surface-subtle px-3.5 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 text-meta font-medium text-ink-muted">
          <Link2 aria-hidden="true" className="h-3.5 w-3.5" />
          <span>同轮门禁阶段</span>
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {gateStages.map((gate) => {
            const clickable =
              gate.targetAttemptId !== null && !gate.isCurrentStage;
            return (
              <button
                key={`${gate.stageId}-${gate.key}`}
                type="button"
                disabled={!clickable}
                onClick={() => {
                  if (gate.targetAttemptId !== null && !gate.isCurrentStage) {
                    onSelectGateAttempt(gate.targetAttemptId);
                  }
                }}
                className={cn(
                  'inline-flex items-center gap-2 rounded-sm border px-2.5 py-1 text-table transition-colors',
                  gate.isCurrentStage
                    ? 'border-accent bg-accent-soft text-accent font-medium cursor-default'
                    : clickable
                      ? 'border-border-default bg-surface text-ink-primary hover:border-accent-border hover:bg-surface-hover cursor-pointer'
                      : 'border-border-subtle bg-surface-inset text-ink-muted cursor-not-allowed opacity-70',
                )}
              >
                <span>{gate.label}</span>
                <StatusPill
                  status={gate.status}
                  tone={gate.statusTone}
                  label={gate.statusLabel}
                  size="sm"
                />
                {gate.attemptCount > 1 ? (
                  <span className="font-mono text-micro text-ink-muted tabular-nums">
                    ×{gate.attemptCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function renderOutputBody(
  viewModel: OutputTabViewModel,
  callbacks: AttemptInspectorCallbacks['output'],
  onSelectTab: (tab: InspectorTabId) => void,
) {
  switch (viewModel.kind) {
    case 'reviewer':
      return (
        <div className="space-y-4">
          <div
            className={cn(
              'rounded-md border p-3.5',
              viewModel.approved
                ? 'border-success-border bg-success-bg/40'
                : 'border-danger-border border-l-[3px] border-l-danger-solid bg-danger-bg/40',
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
              <p className="mt-2 text-body text-ink-primary">
                {viewModel.summary}
              </p>
            ) : null}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <ReviewAxisCard
              axis={viewModel.standards}
              onToggleReport={callbacks.onToggleReviewReport}
            />
            <ReviewAxisCard
              axis={viewModel.spec}
              onToggleReport={callbacks.onToggleReviewReport}
            />
          </div>
        </div>
      );

    case 'retro':
      return (
        <CollapsibleCard
          title="复盘报告（Retro）"
          subtitle="Markdown"
          open={viewModel.reportExpanded}
          onOpenChange={callbacks.onToggleRetroReport}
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

    case 'builder':
      return (
        <div className="space-y-4">
          <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-2">
            <h3 className="text-body font-semibold text-ink-primary">
              构建摘要
            </h3>
            <p className="text-body text-ink-secondary">
              {viewModel.summary || EXPLICIT_UNKNOWN}
            </p>
          </section>

          {viewModel.commitMessage.trim().length > 0 ? (
            <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="inline-flex items-center gap-1.5 text-body font-semibold text-ink-primary">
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
              <pre className="overflow-x-auto whitespace-pre-wrap rounded-sm border border-border-subtle bg-surface-inset p-2.5 font-mono text-table text-ink-primary">
                {viewModel.commitMessage}
              </pre>
            </section>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-2">
              <h3 className="text-body font-semibold text-ink-primary">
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

            <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-2">
              <h3 className="text-body font-semibold text-ink-primary">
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
              'rounded-md border p-3.5 space-y-2.5',
              viewModel.hasViolations
                ? 'border-danger-border border-l-[3px] border-l-danger-solid bg-danger-bg/40'
                : 'border-border-subtle bg-surface',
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

    case 'planner':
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

    case 'decomposer':
      return (
        <div className="space-y-3">
          <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-1.5">
            <h3 className="text-body font-semibold text-ink-primary">
              拆解摘要
            </h3>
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

    case 'scout':
      return (
        <div className="space-y-3">
          <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-1.5">
            <h3 className="text-body font-semibold text-ink-primary">
              调查摘要
            </h3>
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
                    <p className="font-medium text-ink-primary">
                      {item.finding}
                    </p>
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

    case 'quality':
      return (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-subtle bg-surface-subtle px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill
                tone={viewModel.statusTone}
                label={viewModel.statusLabel}
              />
              <span className="text-body font-semibold text-ink-primary">
                质量门禁检查 ({viewModel.checks.length})
              </span>
              {viewModel.simulated ? (
                <span className="rounded-pill border border-warning-border bg-warning-bg px-2 py-0.5 text-micro font-medium text-warning-text">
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
                      'rounded-md border p-3 text-table',
                      check.passed
                        ? 'border-border-subtle bg-surface'
                        : 'border-danger-border border-l-[3px] border-l-danger-solid bg-danger-bg/30',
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
                            <AlertTriangle
                              aria-hidden="true"
                              className="h-3 w-3"
                            />
                            <span>退出码未观测</span>
                          </span>
                        ) : null}
                        {!check.outputComplete ? (
                          <span className="inline-flex items-center gap-1 rounded-pill border border-warning-border bg-warning-bg px-2 py-0 text-micro font-medium text-warning-text">
                            <AlertTriangle
                              aria-hidden="true"
                              className="h-3 w-3"
                            />
                            <span>输出不完整</span>
                          </span>
                        ) : null}
                      </div>

                      {commandId !== null ? (
                        <button
                          type="button"
                          onClick={() =>
                            callbacks.onJumpToCommandLog(commandId)
                          }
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

    case 'implementation-commit':
      return (
        <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <GitCommitHorizontal
              aria-hidden="true"
              className="h-4 w-4 text-ink-muted"
            />
            <h3 className="text-body font-semibold text-ink-primary">
              实现提交
            </h3>
            <StatusPill
              tone={viewModel.status === 'committed' ? 'success' : 'neutral'}
              label={viewModel.statusLabel}
              size="sm"
            />
            {viewModel.commitSha !== null &&
            viewModel.shortCommitSha !== null ? (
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
              <div className="text-meta font-medium text-ink-muted">
                变更文件 ({viewModel.files.length})
              </div>
              <ul className="max-h-60 overflow-y-auto rounded-sm border border-border-subtle bg-surface-inset p-2 font-mono text-meta text-ink-primary space-y-0.5">
                {viewModel.files.map((file) => (
                  <li
                    key={file}
                    className="flex items-center gap-1.5 break-all"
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

    case 'review-base':
      return (
        <section className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-2">
          <h3 className="text-body font-semibold text-ink-primary">
            审查基准提交（reviewBase）
          </h3>
          <div className="flex flex-wrap items-center gap-2 rounded-sm border border-border-subtle bg-surface-inset px-3 py-2 font-mono text-table">
            <span className="font-semibold text-accent">
              {viewModel.shortSha}
            </span>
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

    case 'acceptance':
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
          <StatusPill
            tone={viewModel.statusTone}
            label={viewModel.statusLabel}
          />
          {viewModel.simulated ? (
            <span className="rounded-pill border border-warning-border bg-warning-bg px-2 py-0.5 text-micro font-medium text-warning-text">
              模拟结果
            </span>
          ) : null}
        </section>
      );

    case 'running-empty':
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

    case 'unknown-result':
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

    default: {
      const _exhaustive: never = viewModel;
      return _exhaustive;
    }
  }
}

/**
 * Tab 1「产出与证据」纯展示视图：
 * - 按角色与程序阶段渲染结构化证据卡片
 * - 底部渲染同轮次门禁阶段关联条
 */
export function OutputTabView({
  viewModel,
  callbacks,
  onSelectTab,
}: OutputTabViewProps) {
  return (
    <div className="space-y-4">
      {renderOutputBody(viewModel, callbacks, onSelectTab)}
      <GateStagesStrip
        gateStages={viewModel.gateStages}
        onSelectGateAttempt={callbacks.onSelectGateAttempt}
      />
    </div>
  );
}
