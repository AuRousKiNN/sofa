import { Link2 } from 'lucide-react';
import type { AttemptId } from '../../api';
import { cn, StatusPill } from '../../ui';
import type {
  AttemptInspectorCallbacks,
  InspectorTabId,
  OutputTabViewModel,
  RoundGateStageViewModel,
} from './contracts';
import {
  AcceptanceOutputCard,
  ImplementationCommitOutputCard,
  QualityOutputCard,
  ReviewBaseOutputCard,
  RunningEmptyOutputCard,
  UnknownResultOutputCard,
} from './output-program-cards';
import {
  BuilderOutputCard,
  DecomposerOutputCard,
  PlannerOutputCard,
  RetroOutputCard,
  ReviewerOutputCard,
  ScoutOutputCard,
} from './output-role-cards';

export interface OutputTabViewProps {
  readonly viewModel: OutputTabViewModel;
  readonly callbacks: AttemptInspectorCallbacks['output'];
  readonly onSelectTab: (tab: InspectorTabId) => void;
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
      className="rounded-cell border border-border-default bg-surface-muted px-3.5 py-2.5"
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
        <ReviewerOutputCard
          viewModel={viewModel}
          onToggleReviewReport={callbacks.onToggleReviewReport}
        />
      );
    case 'retro':
      return (
        <RetroOutputCard
          viewModel={viewModel}
          onToggleRetroReport={callbacks.onToggleRetroReport}
        />
      );
    case 'builder':
      return <BuilderOutputCard viewModel={viewModel} />;
    case 'planner':
      return <PlannerOutputCard viewModel={viewModel} />;
    case 'decomposer':
      return <DecomposerOutputCard viewModel={viewModel} />;
    case 'scout':
      return <ScoutOutputCard viewModel={viewModel} />;
    case 'quality':
      return (
        <QualityOutputCard
          viewModel={viewModel}
          onJumpToCommandLog={callbacks.onJumpToCommandLog}
        />
      );
    case 'implementation-commit':
      return <ImplementationCommitOutputCard viewModel={viewModel} />;
    case 'review-base':
      return <ReviewBaseOutputCard viewModel={viewModel} />;
    case 'acceptance':
      return <AcceptanceOutputCard viewModel={viewModel} />;
    case 'running-empty':
      return (
        <RunningEmptyOutputCard
          viewModel={viewModel}
          onSelectTab={onSelectTab}
        />
      );
    case 'unknown-result':
      return (
        <UnknownResultOutputCard
          viewModel={viewModel}
          onSelectTab={onSelectTab}
        />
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
