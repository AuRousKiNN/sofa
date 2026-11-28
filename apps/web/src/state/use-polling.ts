import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { isAbortError } from '../api';
import { PollingRegistryContext, usePollingActivity } from './polling-context';

export type IntervalResolver<T> =
  number | false | ((data: T | null) => number | false);

export interface UsePollingOptions<T> {
  enabled?: boolean;
  intervalMs: IntervalResolver<T>;
  fetcher: (signal: AbortSignal) => Promise<T>;
  resetOnFetcherChange?: boolean;
  pauseWhenGlobalPaused?: boolean;
  onSuccess?: (data: T) => void;
}

export interface UsePollingResult<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  refresh: () => void;
}

function resolveInterval<T>(
  resolver: IntervalResolver<T>,
  data: T | null,
): number | false {
  return typeof resolver === 'function' ? resolver(data) : resolver;
}

/**
 * 串行自适应轮询 Hook：
 * - 上轮 finally 后调度下一次 setTimeout，防止慢请求重叠
 * - 页面隐藏或全局暂停时中止在途请求并停止调度，恢复可见后立即刷新
 * - 全局暂停且页面可见时，手动触发刷新可执行单次请求，完成后保持暂停态
 * - 依赖变更、手动刷新或卸载时 abort 旧请求并通过 requestSeq 防止乱序写入
 * - 静默忽略 AbortError
 */
export function usePolling<T>({
  enabled = true,
  intervalMs,
  fetcher,
  resetOnFetcherChange = false,
  pauseWhenGlobalPaused = true,
  onSuccess,
}: UsePollingOptions<T>): UsePollingResult<T> {
  const pollerId = useId();
  const registry = useContext(PollingRegistryContext);

  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [localRefreshTick, setLocalRefreshTick] = useState<number>(0);

  const requestSeqRef = useRef<number>(0);
  const latestDataRef = useRef<T | null>(null);
  const prevFetcherRef = useRef(fetcher);
  const intervalMsRef = useRef(intervalMs);
  const onSuccessRef = useRef(onSuccess);

  useEffect(() => {
    intervalMsRef.current = intervalMs;
  }, [intervalMs]);

  useEffect(() => {
    onSuccessRef.current = onSuccess;
  }, [onSuccess]);

  useEffect(() => {
    return () => {
      registry?.removePoller(pollerId);
    };
  }, [pollerId, registry]);

  const {
    hidden,
    globalPaused,
    refreshTick: externalRefreshTick,
  } = usePollingActivity();
  const lastExternalRefreshTickRef = useRef<number>(externalRefreshTick);
  const lastLocalRefreshTickRef = useRef<number>(localRefreshTick);

  useEffect(() => {
    const manualRefreshTriggered =
      externalRefreshTick > lastExternalRefreshTickRef.current ||
      localRefreshTick > lastLocalRefreshTickRef.current;
    lastExternalRefreshTickRef.current = externalRefreshTick;
    lastLocalRefreshTickRef.current = localRefreshTick;

    if (prevFetcherRef.current !== fetcher) {
      prevFetcherRef.current = fetcher;
      if (resetOnFetcherChange) {
        latestDataRef.current = null;
        setData(null);
        setError(null);
      }
    }

    const pausedByGlobal = pauseWhenGlobalPaused && globalPaused;
    const singleManualRefresh =
      !hidden && pausedByGlobal && manualRefreshTriggered;

    if (!enabled || hidden || (pausedByGlobal && !manualRefreshTriggered)) {
      registry?.setPollerInterval(pollerId, false);
      setLoading(false);
      return;
    }

    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let activeController: AbortController | null = null;

    if (singleManualRefresh) {
      registry?.setPollerInterval(pollerId, false);
    } else {
      registry?.setPollerInterval(
        pollerId,
        resolveInterval(intervalMsRef.current, latestDataRef.current),
      );
    }

    const runCycle = async () => {
      if (disposed) return;
      const seq = ++requestSeqRef.current;
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      setLoading(true);

      try {
        const result = await fetcher(controller.signal);
        if (
          disposed ||
          controller.signal.aborted ||
          seq !== requestSeqRef.current
        ) {
          return;
        }
        latestDataRef.current = result;
        setData(result);
        setError(null);
        registry?.reportUpdatedAt(Date.now());
        onSuccessRef.current?.(result);
      } catch (cause) {
        if (
          disposed ||
          controller.signal.aborted ||
          seq !== requestSeqRef.current ||
          isAbortError(cause)
        ) {
          return;
        }
        setError(cause);
      } finally {
        if (activeController === controller) {
          activeController = null;
        }
        if (!disposed && seq === requestSeqRef.current) {
          setLoading(false);
          if (!singleManualRefresh) {
            const nextDelay = resolveInterval(
              intervalMsRef.current,
              latestDataRef.current,
            );
            registry?.setPollerInterval(pollerId, nextDelay);
            if (nextDelay !== false) {
              timer = setTimeout(() => {
                void runCycle();
              }, nextDelay);
            }
          }
        }
      }
    };

    void runCycle();

    return () => {
      disposed = true;
      requestSeqRef.current += 1;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      activeController?.abort();
      activeController = null;
    };
  }, [
    enabled,
    externalRefreshTick,
    fetcher,
    globalPaused,
    hidden,
    localRefreshTick,
    pauseWhenGlobalPaused,
    pollerId,
    registry,
    resetOnFetcherChange,
  ]);

  const refresh = useCallback(() => {
    setLocalRefreshTick((tick) => tick + 1);
  }, []);

  return { data, error, loading, refresh };
}
