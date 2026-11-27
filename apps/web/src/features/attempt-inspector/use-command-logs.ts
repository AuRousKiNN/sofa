import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchLogChunk, formatApiErrorMessage, isAbortError } from '../../api';
import type {
  AttemptId,
  CommandDetail,
  CommandId,
  LogStream,
  RunId,
} from '../../api';
import {
  LOG_BATCH_MAX_BYTES,
  LOG_CHUNK_BYTES,
  canContinueBatchLoad,
  createInitialLogProgress,
  nextBatchChunkLimit,
  nextLogBatchState,
  nextLogTailState,
  resetLogBatchCounter,
  selectDefaultLogCommandId,
  shouldSuggestStderr,
} from '../../domain';
import type { LogChunkProgress } from '../../domain';
import { usePolling, usePollingActivity } from '../../state';
import type {
  AttemptInspectorCallbacks,
  CommandLogsTabViewModel,
} from './contracts';
import { shapeLogCommandOptions } from './shaping';

export interface UseCommandLogsOptions {
  readonly runId: RunId;
  readonly attemptId: AttemptId | null;
  readonly commands: readonly CommandDetail[];
  readonly isRunning: boolean;
  readonly enabled: boolean;
  readonly requestedCommandId: CommandId | null;
  readonly onConsumeRequestedCommand: () => void;
}

export interface UseCommandLogsResult {
  readonly viewModel: CommandLogsTabViewModel;
  readonly callbacks: AttemptInspectorCallbacks['logs'];
}

/**
 * 命令流式日志懒加载 Hook：
 * - 仅当 enabled === true（处于「命令日志」Tab）时请求 /api/runs/:id/logs
 * - 跳过 --version 探针命令，优先选中首个失败命令
 * - 支持 64 KiB 分块读取、2 MiB 批量加载上限守卫与手动继续、Follow tail 增量追读与重载
 * - 切换尝试、命令、流或卸载时立即通过 AbortController 中止在途请求并重置偏移量
 */
export function useCommandLogs({
  runId,
  attemptId,
  commands,
  isRunning,
  enabled,
  requestedCommandId,
  onConsumeRequestedCommand,
}: UseCommandLogsOptions): UseCommandLogsResult {
  const [selectedCommandId, setSelectedCommandId] = useState<CommandId | null>(
    () => selectDefaultLogCommandId(commands),
  );
  const [stream, setStream] = useState<LogStream>('stdout');
  const [text, setText] = useState<string>('');
  const [progress, setProgress] = useState<LogChunkProgress>(
    createInitialLogProgress,
  );
  const [followTail, setFollowTail] = useState<boolean>(false);
  const [showLineNumbers, setShowLineNumbers] = useState<boolean>(true);
  const [wrapLines, setWrapLines] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [initialLoadedKey, setInitialLoadedKey] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const { hidden, globalPaused, refreshTick } = usePollingActivity();

  const prevAttemptIdRef = useRef<AttemptId | null>(attemptId);
  const requestSeqRef = useRef<number>(0);
  const inFlightControllerRef = useRef<AbortController | null>(null);
  const inFlightKindRef = useRef<'initial' | 'batch' | null>(null);
  const manualBusyRef = useRef<boolean>(false);
  const progressRef = useRef<LogChunkProgress>(progress);
  progressRef.current = progress;
  const initialLoadedKeyRef = useRef<string | null>(initialLoadedKey);
  initialLoadedKeyRef.current = initialLoadedKey;
  const pendingInitialRecoveryRef = useRef<string | null>(null);
  const hiddenRef = useRef<boolean>(hidden);
  hiddenRef.current = hidden;
  const prevGlobalPausedRef = useRef<boolean>(globalPaused);
  const prevHiddenRef = useRef<boolean>(hidden);
  const lastRefreshTickRef = useRef<number>(refreshTick);

  // 切换尝试时重置命令选择、输出流与 Follow tail 状态
  useEffect(() => {
    if (prevAttemptIdRef.current !== attemptId) {
      prevAttemptIdRef.current = attemptId;
      setStream('stdout');
      setFollowTail(false);
      setSelectedCommandId(selectDefaultLogCommandId(commands));
    }
  }, [attemptId, commands]);

  // 响应 quality 检查项跳转到指定命令，或在当前选中无效时回退默认命令
  useEffect(() => {
    if (
      requestedCommandId !== null &&
      commands.some((cmd) => cmd.id === requestedCommandId)
    ) {
      setSelectedCommandId(requestedCommandId);
      setStream('stdout');
      onConsumeRequestedCommand();
      return;
    }
    if (
      selectedCommandId === null ||
      !commands.some((cmd) => cmd.id === selectedCommandId)
    ) {
      setSelectedCommandId(selectDefaultLogCommandId(commands));
    }
  }, [
    commands,
    onConsumeRequestedCommand,
    requestedCommandId,
    selectedCommandId,
  ]);

  const effectiveCommandId = useMemo(() => {
    if (
      requestedCommandId !== null &&
      commands.some((cmd) => cmd.id === requestedCommandId)
    ) {
      return requestedCommandId;
    }
    if (
      selectedCommandId !== null &&
      commands.some((cmd) => cmd.id === selectedCommandId)
    ) {
      return selectedCommandId;
    }
    return selectDefaultLogCommandId(commands);
  }, [commands, requestedCommandId, selectedCommandId]);

  const activeLogKey =
    enabled && attemptId !== null && effectiveCommandId !== null
      ? `${runId}::${attemptId}::${effectiveCommandId}::${stream}`
      : null;

  const activeLogKeyRef = useRef<string | null>(activeLogKey);
  activeLogKeyRef.current = activeLogKey;

  const abortInFlightRequests = useCallback(() => {
    requestSeqRef.current += 1;
    const controller = inFlightControllerRef.current;
    if (controller !== null) {
      inFlightControllerRef.current = null;
      controller.abort();
    }
    inFlightKindRef.current = null;
    manualBusyRef.current = false;
  }, []);

  const abortForSuspension = useCallback(() => {
    const keySnapshot = activeLogKeyRef.current;
    if (
      keySnapshot !== null &&
      initialLoadedKeyRef.current !== keySnapshot &&
      inFlightKindRef.current === 'initial'
    ) {
      pendingInitialRecoveryRef.current = keySnapshot;
    }
    abortInFlightRequests();
    setLoading(false);
  }, [abortInFlightRequests]);

  // 独立响应 globalPaused 变化：进入全局暂停时中止在途请求并标记未完成的首块以待恢复
  useEffect(() => {
    const wasPaused = prevGlobalPausedRef.current;
    prevGlobalPausedRef.current = globalPaused;
    if (!wasPaused && globalPaused) {
      abortForSuspension();
    }
  }, [abortForSuspension, globalPaused]);

  // 独立响应 hidden 变化：即便已处于全局暂停态，切后台仍立即中止手动触发的在途请求
  useEffect(() => {
    const wasHidden = prevHiddenRef.current;
    prevHiddenRef.current = hidden;
    if (!wasHidden && hidden) {
      abortForSuspension();
    }
  }, [abortForSuspension, hidden]);

  const fetchAndApplyChunk = useCallback(
    async ({
      command,
      offset,
      limit,
      baseProgress,
      mode,
      replaceText,
      keySnapshot,
      seq,
      signal,
    }: {
      readonly command: CommandId;
      readonly offset: number;
      readonly limit: number;
      readonly baseProgress: LogChunkProgress;
      readonly mode: 'batch' | 'tail';
      readonly replaceText: boolean;
      readonly keySnapshot: string;
      readonly seq: number;
      readonly signal: AbortSignal;
    }): Promise<LogChunkProgress | null> => {
      const chunk = await fetchLogChunk(
        {
          runId,
          command,
          stream,
          offset,
          limit,
        },
        signal,
      );
      if (
        signal.aborted ||
        seq !== requestSeqRef.current ||
        activeLogKeyRef.current !== keySnapshot
      ) {
        return null;
      }
      if (mode === 'tail' && chunk.bytesRead === 0 && baseProgress.eof) {
        return baseProgress;
      }
      const nextProg =
        mode === 'tail'
          ? nextLogTailState(baseProgress, chunk, limit)
          : nextLogBatchState({
              state: baseProgress,
              chunk,
              requestedLimit: limit,
            });
      progressRef.current = nextProg;
      if (replaceText) {
        setText(chunk.text);
      } else if (chunk.text.length > 0) {
        setText((prev) => prev + chunk.text);
      }
      setProgress(nextProg);
      return nextProg;
    },
    [runId, stream],
  );

  const runManagedLogRequest = useCallback(
    async ({
      kind,
      task,
    }: {
      readonly kind: 'initial' | 'batch';
      readonly task: (context: {
        readonly seq: number;
        readonly signal: AbortSignal;
      }) => Promise<void>;
    }): Promise<void> => {
      abortInFlightRequests();
      const controller = new AbortController();
      inFlightControllerRef.current = controller;
      inFlightKindRef.current = kind;
      manualBusyRef.current = true;
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setError(null);

      try {
        await task({ seq, signal: controller.signal });
      } catch (cause) {
        if (
          controller.signal.aborted ||
          seq !== requestSeqRef.current ||
          isAbortError(cause)
        ) {
          return;
        }
        setError(formatApiErrorMessage(cause, '读取命令日志失败'));
      } finally {
        if (inFlightControllerRef.current === controller) {
          inFlightControllerRef.current = null;
          inFlightKindRef.current = null;
          manualBusyRef.current = false;
        }
        if (!controller.signal.aborted && seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [abortInFlightRequests],
  );

  const startInitialChunkLoad = useCallback(
    (keySnapshot: string, commandId: CommandId) => {
      void runManagedLogRequest({
        kind: 'initial',
        task: async ({ seq, signal }) => {
          pendingInitialRecoveryRef.current = null;
          const applied = await fetchAndApplyChunk({
            command: commandId,
            offset: 0,
            limit: LOG_CHUNK_BYTES,
            baseProgress: createInitialLogProgress(),
            mode: 'batch',
            replaceText: true,
            keySnapshot,
            seq,
            signal,
          });
          if (applied === null) return;
          setError(null);
          initialLoadedKeyRef.current = keySnapshot;
          setInitialLoadedKey(keySnapshot);
          pendingInitialRecoveryRef.current = null;
        },
      });
    },
    [fetchAndApplyChunk, runManagedLogRequest],
  );

  // 切换尝试、命令、流、退出日志 Tab 或卸载时中止在途请求并重置状态
  useEffect(() => {
    abortInFlightRequests();
    setText('');
    const initial = createInitialLogProgress();
    progressRef.current = initial;
    setProgress(initial);
    setError(null);
    initialLoadedKeyRef.current = null;
    setInitialLoadedKey(null);
    pendingInitialRecoveryRef.current = null;

    if (
      !enabled ||
      attemptId === null ||
      effectiveCommandId === null ||
      activeLogKey === null
    ) {
      setLoading(false);
      return;
    }

    if (hiddenRef.current) {
      pendingInitialRecoveryRef.current = activeLogKey;
      setLoading(false);
      return () => {
        abortInFlightRequests();
      };
    }

    startInitialChunkLoad(activeLogKey, effectiveCommandId);

    return () => {
      abortInFlightRequests();
    };
  }, [
    abortInFlightRequests,
    activeLogKey,
    attemptId,
    effectiveCommandId,
    enabled,
    reloadNonce,
    startInitialChunkLoad,
  ]);

  // 首块初始化因暂停/切后台被中止后，恢复前台且取消暂停或暂停态点击顶栏刷新时自动补发首块
  useEffect(() => {
    const manualRefreshTriggered = refreshTick > lastRefreshTickRef.current;
    lastRefreshTickRef.current = refreshTick;

    if (
      activeLogKey === null ||
      effectiveCommandId === null ||
      initialLoadedKeyRef.current === activeLogKey ||
      pendingInitialRecoveryRef.current !== activeLogKey ||
      inFlightControllerRef.current !== null
    ) {
      return;
    }

    if (!hidden && (!globalPaused || manualRefreshTriggered)) {
      startInitialChunkLoad(activeLogKey, effectiveCommandId);
    }
  }, [
    activeLogKey,
    effectiveCommandId,
    globalPaused,
    hidden,
    refreshTick,
    startInitialChunkLoad,
  ]);

  const runChunkedBatch = useCallback(
    async (mode: 'single' | 'to-end' | 'continue') => {
      const keySnapshot = activeLogKeyRef.current;
      if (
        !enabled ||
        hiddenRef.current ||
        attemptId === null ||
        effectiveCommandId === null ||
        keySnapshot === null
      ) {
        return;
      }

      await runManagedLogRequest({
        kind: 'batch',
        task: async ({ seq, signal }) => {
          let workingProgress =
            mode === 'continue' || mode === 'to-end'
              ? resetLogBatchCounter(progressRef.current)
              : progressRef.current;
          if (mode === 'continue' || mode === 'to-end') {
            progressRef.current = workingProgress;
            setProgress(workingProgress);
          }

          if (mode === 'single') {
            await fetchAndApplyChunk({
              command: effectiveCommandId,
              offset: workingProgress.offset,
              limit: LOG_CHUNK_BYTES,
              baseProgress: workingProgress,
              mode: 'batch',
              replaceText: false,
              keySnapshot,
              seq,
              signal,
            });
            return;
          }

          while (canContinueBatchLoad(workingProgress)) {
            const limit = nextBatchChunkLimit({
              batchBytesLoaded: workingProgress.batchBytesLoaded,
            });
            if (limit <= 0) break;
            const nextProg = await fetchAndApplyChunk({
              command: effectiveCommandId,
              offset: workingProgress.offset,
              limit,
              baseProgress: workingProgress,
              mode: 'batch',
              replaceText: false,
              keySnapshot,
              seq,
              signal,
            });
            if (nextProg === null) return;
            workingProgress = nextProg;
          }
        },
      });
    },
    [
      attemptId,
      effectiveCommandId,
      enabled,
      fetchAndApplyChunk,
      runManagedLogRequest,
    ],
  );

  const tailEnabled =
    enabled &&
    followTail &&
    isRunning &&
    effectiveCommandId !== null &&
    activeLogKey !== null &&
    initialLoadedKey === activeLogKey;

  const tailFetcher = useCallback(
    async (signal: AbortSignal): Promise<number> => {
      const keySnapshot = activeLogKeyRef.current;
      if (
        !tailEnabled ||
        effectiveCommandId === null ||
        keySnapshot === null ||
        manualBusyRef.current
      ) {
        return progressRef.current.offset;
      }
      const seq = requestSeqRef.current;
      await fetchAndApplyChunk({
        command: effectiveCommandId,
        offset: progressRef.current.offset,
        limit: LOG_CHUNK_BYTES,
        baseProgress: progressRef.current,
        mode: 'tail',
        replaceText: false,
        keySnapshot,
        seq,
        signal,
      });
      return progressRef.current.offset;
    },
    [effectiveCommandId, fetchAndApplyChunk, tailEnabled],
  );

  usePolling({
    enabled: tailEnabled,
    intervalMs: tailEnabled ? 1500 : false,
    fetcher: tailFetcher,
  });

  const onSelectCommand = useCallback(
    (commandId: CommandId) => {
      if (commandId === selectedCommandId) return;
      setSelectedCommandId(commandId);
    },
    [selectedCommandId],
  );

  const onSelectStream = useCallback(
    (nextStream: LogStream) => {
      if (nextStream === stream) return;
      setStream(nextStream);
    },
    [stream],
  );

  const onLoadNextChunk = useCallback(() => {
    void runChunkedBatch('single');
  }, [runChunkedBatch]);

  const onLoadToEnd = useCallback(() => {
    void runChunkedBatch('to-end');
  }, [runChunkedBatch]);

  const onContinuePastLimit = useCallback(() => {
    void runChunkedBatch('continue');
  }, [runChunkedBatch]);

  const onToggleFollowTail = useCallback(() => {
    setFollowTail((prev) => !prev);
  }, []);

  const onReload = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const onToggleLineNumbers = useCallback(() => {
    setShowLineNumbers((prev) => !prev);
  }, []);

  const onToggleWrapLines = useCallback(() => {
    setWrapLines((prev) => !prev);
  }, []);

  const commandOptions = useMemo(
    () => shapeLogCommandOptions(commands),
    [commands],
  );

  const selectedCommand = useMemo(
    () => commands.find((cmd) => cmd.id === effectiveCommandId) ?? null,
    [commands, effectiveCommandId],
  );

  const viewModel = useMemo<CommandLogsTabViewModel>(
    () => ({
      commands: commandOptions,
      selectedCommandId: effectiveCommandId,
      stream,
      suggestStderr: shouldSuggestStderr(selectedCommand, stream),
      text,
      offset: progress.offset,
      bytesRead: progress.loadedBytes,
      eof: progress.eof,
      chunkSize: LOG_CHUNK_BYTES,
      batchLoadedBytes: progress.batchBytesLoaded,
      batchMaxBytes: LOG_BATCH_MAX_BYTES,
      hitBatchLimit: progress.batchLimitReached,
      followTail,
      canFollowTail: isRunning,
      showLineNumbers,
      wrapLines,
      loading,
      error,
    }),
    [
      commandOptions,
      effectiveCommandId,
      error,
      followTail,
      isRunning,
      loading,
      progress,
      selectedCommand,
      showLineNumbers,
      stream,
      text,
      wrapLines,
    ],
  );

  const callbacks = useMemo<AttemptInspectorCallbacks['logs']>(
    () => ({
      onSelectCommand,
      onSelectStream,
      onLoadNextChunk,
      onLoadToEnd,
      onContinuePastLimit,
      onToggleFollowTail,
      onReload,
      onToggleLineNumbers,
      onToggleWrapLines,
    }),
    [
      onContinuePastLimit,
      onLoadNextChunk,
      onLoadToEnd,
      onReload,
      onSelectCommand,
      onSelectStream,
      onToggleFollowTail,
      onToggleLineNumbers,
      onToggleWrapLines,
    ],
  );

  return { viewModel, callbacks };
}
