import { JsonViewer } from '../../ui';
import type {
  AttemptInspectorCallbacks,
  RawJsonTabViewModel,
} from './contracts';

export interface RawJsonTabViewProps {
  readonly viewModel: RawJsonTabViewModel;
  readonly callbacks: AttemptInspectorCallbacks['json'];
}

/**
 * Tab 5「原始 JSON」纯展示视图：
 * - 复用 L3 JsonViewer 基元，以受控折叠状态呈现完整阶段尝试响应
 */
export function RawJsonTabView({ viewModel, callbacks }: RawJsonTabViewProps) {
  return (
    <JsonViewer
      formatted={viewModel.formatted}
      lines={viewModel.lines}
      topLevelEntries={viewModel.topLevelEntries}
      collapsedKeys={viewModel.collapsedKeys}
      onToggleCollapseKey={callbacks.onToggleCollapseKey}
      onExpandAll={callbacks.onExpandAll}
      onCollapseAll={callbacks.onCollapseAll}
      copyLabel="复制原始 JSON"
    />
  );
}
