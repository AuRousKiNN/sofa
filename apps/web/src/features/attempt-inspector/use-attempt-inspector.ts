import { useCallback, useEffect, useMemo, useState } from 'react';
import { mergeEvents, selectDefaultAttemptId } from '../../domain';
import type { EventFilterKind } from '../../domain';
import type {
  AttemptInspectorCallbacks,
  AttemptInspectorProps,
  AttemptInspectorViewModel,
  PromptCardId,
  PromptViewMode,
  UseAttemptInspectorOptions,
} from './contracts';
import {
  computeInspectorTabs,
  shapeEventsTab,
  shapeInspectorHeader,
  shapeModelTab,
  shapeOutputTab,
  shapePinnedErrorBanner,
  shapeRawJsonTab,
  tryParseAgentRecord,
} from './shaping';
import { useAttemptData } from './use-attempt-data';
import { useCommandLogs } from './use-command-logs';
import { useInspectorTabs } from './use-inspector-tabs';

/**
 * 阶段尝试检验器主无头编排 Hook：
 * - 组合详情/事件游标排干（useAttemptData）、本地粘性 Tab（useInspectorTabs）与按需分块日志（useCommandLogs）
 * - 严格保持 Props-driven 契约，输出冻结的 AttemptInspectorViewModel 与 AttemptInspectorCallbacks
 * - 切换 attemptId 时重置每尝试局部折叠/筛选/高亮态，同时保留支持的 Tab 粘性
 */
export function useAttemptInspector({
  runId,
  attemptId,
  runDetail,
  matrixCollapsed,
  onSelectAttempt,
  onToggleMatrixCollapsed,
  onResetToDefaultAttempt,
}: UseAttemptInspectorOptions): AttemptInspectorProps {
  const { lookup, refresh } = useAttemptData({ runId, attemptId });

  const [reviewReportExpanded, setReviewReportExpanded] = useState<{
    readonly standards: boolean;
    readonly spec: boolean;
  }>({ standards: false, spec: false });
  const [retroReportExpanded, setRetroReportExpanded] = useState<boolean>(true);

  const [eventFilter, setEventFilter] = useState<EventFilterKind>('all');
  const [eventQuery, setEventQuery] = useState<string>('');
  const [expandedEventKeys, setExpandedEventKeys] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [highlightedEventRowKey, setHighlightedEventRowKey] = useState<
    string | null
  >(null);

  const [promptCollapsed, setPromptCollapsed] = useState<
    Readonly<Record<PromptCardId, boolean>>
  >({ input: true, instructions: true });
  const [promptViewMode, setPromptViewMode] = useState<
    Readonly<Record<PromptCardId, PromptViewMode>>
  >({ input: 'text', instructions: 'text' });

  const [collapsedJsonKeys, setCollapsedJsonKeys] = useState<
    ReadonlySet<string>
  >(() => new Set());

  // 切换尝试时重置每尝试的展开、折叠、筛选与定位态
  useEffect(() => {
    setReviewReportExpanded({ standards: false, spec: false });
    setRetroReportExpanded(true);
    setEventFilter('all');
    setEventQuery('');
    setExpandedEventKeys(new Set());
    setHighlightedEventRowKey(null);
    setPromptCollapsed({ input: true, instructions: true });
    setPromptViewMode({ input: 'text', instructions: 'text' });
    setCollapsedJsonKeys(new Set());
  }, [attemptId]);

  const readyData = lookup.status === 'ready' ? lookup : null;

  const agentRecord = useMemo(
    () =>
      readyData ? tryParseAgentRecord(readyData.detail.attempt.result) : null,
    [readyData],
  );

  const mergedEvents = useMemo(
    () => (readyData ? mergeEvents(readyData.events) : []),
    [readyData],
  );

  const header = useMemo(
    () =>
      readyData
        ? shapeInspectorHeader({
            detail: readyData.detail,
            runDetail,
            agentRecord,
          })
        : null,
    [agentRecord, readyData, runDetail],
  );

  const errorBanner = useMemo(
    () => (readyData ? shapePinnedErrorBanner(readyData.detail) : null),
    [readyData],
  );

  const output = useMemo(
    () =>
      readyData
        ? shapeOutputTab({
            detail: readyData.detail,
            runDetail,
            agentRecord,
            eventCount: mergedEvents.length,
            reviewReportExpanded,
            retroReportExpanded,
          })
        : null,
    [
      agentRecord,
      mergedEvents.length,
      readyData,
      retroReportExpanded,
      reviewReportExpanded,
      runDetail,
    ],
  );

  const model = useMemo(
    () =>
      readyData
        ? shapeModelTab({
            detail: readyData.detail,
            agentRecord,
            promptCollapsed,
            promptViewMode,
          })
        : null,
    [agentRecord, promptCollapsed, promptViewMode, readyData],
  );

  const events = useMemo(
    () =>
      readyData
        ? shapeEventsTab({
            mergedEvents,
            filter: eventFilter,
            q: eventQuery,
            expandedKeys: expandedEventKeys,
            highlightedRowKey: highlightedEventRowKey,
          })
        : null,
    [
      eventFilter,
      eventQuery,
      expandedEventKeys,
      highlightedEventRowKey,
      mergedEvents,
      readyData,
    ],
  );

  const json = useMemo(
    () =>
      readyData
        ? shapeRawJsonTab({
            detail: readyData.detail,
            collapsedKeys: collapsedJsonKeys,
          })
        : null,
    [collapsedJsonKeys, readyData],
  );

  const capabilityTabs = useMemo(() => {
    if (!readyData || !output) return null;
    return computeInspectorTabs({
      detail: readyData.detail,
      output,
      mergedEvents,
      model,
      activeTab: 'output',
    });
  }, [mergedEvents, model, output, readyData]);

  const {
    activeTab,
    selectTab,
    jumpToCommandLog,
    pendingCommandJumpId,
    clearPendingCommandJump,
  } = useInspectorTabs({
    attemptId,
    tabs: capabilityTabs,
  });

  const tabs = useMemo(
    () =>
      capabilityTabs
        ? capabilityTabs.map((tab) => ({
            ...tab,
            active: tab.id === activeTab,
          }))
        : [],
    [activeTab, capabilityTabs],
  );

  const readyCommands = useMemo(
    () => (readyData ? readyData.detail.attempt.commands : []),
    [readyData],
  );
  const isAttemptRunning =
    readyData !== null && readyData.detail.attempt.status === 'running';

  const { viewModel: logsViewModel, callbacks: logsCallbacks } = useCommandLogs(
    {
      runId,
      attemptId,
      commands: readyCommands,
      isRunning: isAttemptRunning,
      enabled: readyData !== null && activeTab === 'logs',
      requestedCommandId: pendingCommandJumpId,
      onConsumeRequestedCommand: clearPendingCommandJump,
    },
  );

  const onToggleReviewReport = useCallback((axis: 'standards' | 'spec') => {
    setReviewReportExpanded((prev) => ({
      ...prev,
      [axis]: !prev[axis],
    }));
  }, []);

  const onToggleRetroReport = useCallback(() => {
    setRetroReportExpanded((prev) => !prev);
  }, []);

  const onToggleEventExpanded = useCallback((rowKey: string) => {
    setExpandedEventKeys((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  }, []);

  const firstFailedRowKey = events?.firstFailedRowKey ?? null;
  const onJumpToFirstFailed = useCallback(() => {
    if (!firstFailedRowKey) return;
    setHighlightedEventRowKey(firstFailedRowKey);
    setExpandedEventKeys((prev) => {
      if (prev.has(firstFailedRowKey)) return prev;
      const next = new Set(prev);
      next.add(firstFailedRowKey);
      return next;
    });
  }, [firstFailedRowKey]);

  const onResetEventFilters = useCallback(() => {
    setEventFilter('all');
    setEventQuery('');
    setHighlightedEventRowKey(null);
  }, []);

  const onTogglePromptCollapsed = useCallback((id: PromptCardId) => {
    setPromptCollapsed((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  }, []);

  const onChangePromptViewMode = useCallback(
    (id: PromptCardId, mode: PromptViewMode) => {
      setPromptViewMode((prev) => ({
        ...prev,
        [id]: mode,
      }));
    },
    [],
  );

  const onToggleCollapseJsonKey = useCallback((key: string) => {
    setCollapsedJsonKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const onExpandAllJson = useCallback(() => {
    setCollapsedJsonKeys(new Set());
  }, []);

  const collapsibleJsonKeys = useMemo(
    () =>
      json
        ? json.topLevelEntries
            .filter((entry) => entry.collapsible)
            .map((entry) => entry.key)
        : [],
    [json],
  );

  const onCollapseAllJson = useCallback(() => {
    setCollapsedJsonKeys(new Set(collapsibleJsonKeys));
  }, [collapsibleJsonKeys]);

  const canResetToDefault = useMemo(() => {
    if (runDetail === null) return true;
    return selectDefaultAttemptId(runDetail) !== null;
  }, [runDetail]);

  const viewModel = useMemo<AttemptInspectorViewModel>(() => {
    switch (lookup.status) {
      case 'idle':
      case 'loading':
        return {
          state: 'loading',
          attemptId,
          matrixCollapsed,
        };
      case 'not-found':
        return {
          state: 'not-found',
          attemptId,
          matrixCollapsed,
          message: lookup.message,
          canResetToDefault,
        };
      case 'error':
        return {
          state: 'error',
          attemptId,
          matrixCollapsed,
          errorCode: lookup.code,
          errorKind: lookup.kind,
          message: lookup.message,
        };
      case 'ready': {
        if (!header || !output || !events || !json) {
          return {
            state: 'loading',
            attemptId,
            matrixCollapsed,
          };
        }
        return {
          state: 'ready',
          attemptId: lookup.detail.attempt.id,
          matrixCollapsed,
          refreshing: lookup.refreshing,
          header,
          errorBanner,
          tabs,
          activeTab,
          output,
          events,
          model,
          logs: logsViewModel,
          json,
        };
      }
      default: {
        const _exhaustive: never = lookup;
        return _exhaustive;
      }
    }
  }, [
    activeTab,
    attemptId,
    canResetToDefault,
    errorBanner,
    events,
    header,
    json,
    logsViewModel,
    lookup,
    matrixCollapsed,
    model,
    output,
    tabs,
  ]);

  const callbacks = useMemo<AttemptInspectorCallbacks>(
    () => ({
      onToggleMatrixCollapsed,
      onResetToDefaultAttempt,
      onRetry: refresh,
      onSelectAttempt,
      onSelectTab: selectTab,
      output: {
        onToggleReviewReport,
        onToggleRetroReport,
        onJumpToCommandLog: jumpToCommandLog,
        onSelectGateAttempt: onSelectAttempt,
      },
      events: {
        onChangeFilter: setEventFilter,
        onChangeQuery: setEventQuery,
        onToggleExpanded: onToggleEventExpanded,
        onJumpToFirstFailed,
        onResetFilters: onResetEventFilters,
      },
      model: {
        onTogglePromptCollapsed,
        onChangePromptViewMode,
      },
      logs: logsCallbacks,
      json: {
        onToggleCollapseKey: onToggleCollapseJsonKey,
        onExpandAll: onExpandAllJson,
        onCollapseAll: onCollapseAllJson,
      },
    }),
    [
      jumpToCommandLog,
      logsCallbacks,
      onChangePromptViewMode,
      onCollapseAllJson,
      onExpandAllJson,
      onJumpToFirstFailed,
      onResetEventFilters,
      onResetToDefaultAttempt,
      onSelectAttempt,
      onToggleCollapseJsonKey,
      onToggleEventExpanded,
      onToggleMatrixCollapsed,
      onTogglePromptCollapsed,
      onToggleRetroReport,
      onToggleReviewReport,
      refresh,
      selectTab,
    ],
  );

  return { viewModel, callbacks };
}
