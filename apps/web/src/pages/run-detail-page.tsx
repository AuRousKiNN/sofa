import type { AttemptId, RunId } from '../api';
import {
  AttemptInspector,
  useAttemptInspector,
} from '../features/attempt-inspector';
import type { UseAttemptInspectorOptions } from '../features/attempt-inspector';
import { RunDetailView, useRunDetail } from '../features/run-detail';
import type { UseRunDetailOptions } from '../features/run-detail';
import { useRouter } from '../router';

function RunAttemptInspectorSlot(options: UseAttemptInspectorOptions) {
  const inspectorProps = useAttemptInspector(options);
  return <AttemptInspector {...inspectorProps} />;
}

export interface RunDetailPageProps {
  readonly runId: RunId;
  readonly attemptId: AttemptId | null;
  readonly mobileSidebar?: UseRunDetailOptions['mobileSidebar'];
}

/** `/runs/:id` 与 `/runs/:id/attempts/:attemptId` 运行详情薄路由编排。 */
export function RunDetailPage({
  runId,
  attemptId,
  mobileSidebar,
}: RunDetailPageProps) {
  const { push } = useRouter();
  const { viewModel, callbacks } = useRunDetail({
    runId,
    selectedAttemptId: attemptId,
    mobileSidebar,
  });

  const activeAttemptId = attemptId ?? viewModel.defaultAttemptId;

  const inspectorSlot =
    viewModel.diagnostic.kind === 'ready' && activeAttemptId !== null ? (
      <RunAttemptInspectorSlot
        runId={runId}
        attemptId={activeAttemptId}
        runDetail={viewModel.detail}
        matrixCollapsed={viewModel.matrix?.collapsed ?? false}
        onSelectAttempt={callbacks.onSelectAttempt}
        onToggleMatrixCollapsed={callbacks.onToggleMatrixCollapsed}
        onResetToDefaultAttempt={callbacks.onSelectDefaultAttempt}
      />
    ) : undefined;

  return (
    <RunDetailView
      viewModel={viewModel}
      callbacks={callbacks}
      onNavigate={push}
      inspectorSlot={inspectorSlot}
    />
  );
}
