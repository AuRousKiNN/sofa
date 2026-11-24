import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AttemptId, CommandId } from '../../api';
import type { InspectorTabDescriptor, InspectorTabId } from './contracts';

export interface UseInspectorTabsOptions {
  readonly attemptId: AttemptId | null;
  readonly tabs: readonly InspectorTabDescriptor[] | null;
}

export interface UseInspectorTabsResult {
  readonly activeTab: InspectorTabId;
  readonly selectTab: (tab: InspectorTabId) => void;
  readonly jumpToCommandLog: (commandId: CommandId) => void;
  readonly pendingCommandJumpId: CommandId | null;
  readonly clearPendingCommandJump: () => void;
}

/**
 * 本地粘性 Tab 状态机（不写入 URL）：
 * - 默认停留在「产出与证据」（'output'）
 * - 切换尝试时，目标尝试支持当前 Tab 则保持粘性，否则自动回退至 'output'
 * - 尝试未加载完（tabs === null）时不提前重置 preferredTab，避免切换闪烁丢失粘性
 * - 支持从 quality 检查项一键跳至 'logs' Tab 并指定目标命令 ID
 */
export function useInspectorTabs({
  attemptId,
  tabs,
}: UseInspectorTabsOptions): UseInspectorTabsResult {
  const [preferredTab, setPreferredTab] = useState<InspectorTabId>('output');
  const [pendingCommandJumpId, setPendingCommandJumpId] =
    useState<CommandId | null>(null);

  useEffect(() => {
    setPendingCommandJumpId(null);
  }, [attemptId]);

  const activeTab = useMemo<InspectorTabId>(() => {
    if (tabs === null) return preferredTab;
    const descriptor = tabs.find((tab) => tab.id === preferredTab);
    if (!descriptor || descriptor.disabled) {
      return 'output';
    }
    return preferredTab;
  }, [preferredTab, tabs]);

  useEffect(() => {
    if (tabs === null) return;
    const descriptor = tabs.find((tab) => tab.id === preferredTab);
    if (!descriptor || descriptor.disabled) {
      setPreferredTab('output');
    }
  }, [preferredTab, tabs]);

  const selectTab = useCallback(
    (tab: InspectorTabId) => {
      if (tabs !== null) {
        const descriptor = tabs.find((item) => item.id === tab);
        if (descriptor?.disabled) return;
      }
      setPreferredTab(tab);
    },
    [tabs],
  );

  const jumpToCommandLog = useCallback((commandId: CommandId) => {
    setPreferredTab('logs');
    setPendingCommandJumpId(commandId);
  }, []);

  const clearPendingCommandJump = useCallback(() => {
    setPendingCommandJumpId(null);
  }, []);

  return {
    activeTab,
    selectTab,
    jumpToCommandLog,
    pendingCommandJumpId,
    clearPendingCommandJump,
  };
}
