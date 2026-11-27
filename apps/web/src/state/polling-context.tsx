import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { readDocumentHidden, subscribeVisibilityChange } from './visibility';

export type PollingStatus = 'live' | 'idle' | 'paused';

export interface PollingControlValue {
  paused: boolean;
  hidden: boolean;
  status: PollingStatus;
  activeIntervalMs: number | null;
  lastUpdatedAt: number | null;
  pause: () => void;
  resume: () => void;
  togglePaused: () => void;
  triggerRefresh: () => void;
}

export interface PollingRegistryValue {
  paused: boolean;
  hidden: boolean;
  refreshTick: number;
  setPollerInterval: (id: string, intervalMs: number | false) => void;
  removePoller: (id: string) => void;
  reportUpdatedAt: (timestamp: number) => void;
}

export const PollingControlContext = createContext<PollingControlValue | null>(
  null,
);

export const PollingRegistryContext =
  createContext<PollingRegistryValue | null>(null);

export function PollingProvider({ children }: { children: ReactNode }) {
  const [paused, setPaused] = useState(false);
  const [hidden, setHidden] = useState(readDocumentHidden);
  const [refreshTick, setRefreshTick] = useState(0);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [pollerIntervals, setPollerIntervals] = useState<
    ReadonlyMap<string, number | false>
  >(() => new Map());

  useEffect(() => subscribeVisibilityChange(setHidden), []);

  const pause = useCallback(() => {
    setPaused(true);
  }, []);

  const resume = useCallback(() => {
    setPaused(false);
  }, []);

  const togglePaused = useCallback(() => {
    setPaused((prev) => !prev);
  }, []);

  const triggerRefresh = useCallback(() => {
    setRefreshTick((tick) => tick + 1);
  }, []);

  const setPollerInterval = useCallback(
    (id: string, intervalMs: number | false) => {
      setPollerIntervals((prev) => {
        if (prev.get(id) === intervalMs) return prev;
        const next = new Map(prev);
        next.set(id, intervalMs);
        return next;
      });
    },
    [],
  );

  const removePoller = useCallback((id: string) => {
    setPollerIntervals((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const reportUpdatedAt = useCallback((timestamp: number) => {
    setLastUpdatedAt(timestamp);
  }, []);

  const activeIntervalMs = useMemo(() => {
    if (paused || hidden) return null;
    let minInterval = Infinity;
    for (const value of pollerIntervals.values()) {
      if (typeof value === 'number' && value < minInterval) {
        minInterval = value;
      }
    }
    return Number.isFinite(minInterval) ? minInterval : null;
  }, [hidden, paused, pollerIntervals]);

  const status: PollingStatus = useMemo(() => {
    if (paused || hidden) return 'paused';
    if (activeIntervalMs !== null && activeIntervalMs <= 2500) return 'live';
    return 'idle';
  }, [activeIntervalMs, hidden, paused]);

  const controlValue = useMemo<PollingControlValue>(
    () => ({
      paused,
      hidden,
      status,
      activeIntervalMs,
      lastUpdatedAt,
      pause,
      resume,
      togglePaused,
      triggerRefresh,
    }),
    [
      activeIntervalMs,
      hidden,
      lastUpdatedAt,
      pause,
      paused,
      resume,
      status,
      togglePaused,
      triggerRefresh,
    ],
  );

  const registryValue = useMemo<PollingRegistryValue>(
    () => ({
      paused,
      hidden,
      refreshTick,
      setPollerInterval,
      removePoller,
      reportUpdatedAt,
    }),
    [
      hidden,
      paused,
      refreshTick,
      removePoller,
      reportUpdatedAt,
      setPollerInterval,
    ],
  );

  return (
    <PollingControlContext.Provider value={controlValue}>
      <PollingRegistryContext.Provider value={registryValue}>
        {children}
      </PollingRegistryContext.Provider>
    </PollingControlContext.Provider>
  );
}

export interface PollingActivityOptions {
  readonly pauseWhenGlobalPaused?: boolean;
}

export interface PollingActivityState {
  readonly hidden: boolean;
  readonly globalPaused: boolean;
  readonly isPaused: boolean;
  readonly refreshTick: number;
}

export function usePollingControl(): PollingControlValue {
  const ctx = useContext(PollingControlContext);
  if (!ctx) {
    throw new Error('usePollingControl 必须在 PollingProvider 内使用');
  }
  return ctx;
}

/**
 * 公开只读轮询活跃度与暂停状态 Hook：
 * - 在 PollingProvider 内共享全局暂停态、页面可见性与顶栏手动刷新计数
 * - 在独立挂载（无 PollingProvider）时自动回退至本地 document visibilitychange 订阅
 */
export function usePollingActivity(
  options?: PollingActivityOptions,
): PollingActivityState {
  const pauseWhenGlobalPaused = options?.pauseWhenGlobalPaused ?? true;
  const registry = useContext(PollingRegistryContext);
  const [localHidden, setLocalHidden] = useState<boolean>(readDocumentHidden);

  useEffect(() => {
    if (registry !== null) return;
    return subscribeVisibilityChange(setLocalHidden);
  }, [registry]);

  const hidden = registry ? registry.hidden : localHidden;
  const globalPaused = registry ? registry.paused : false;
  const refreshTick = registry ? registry.refreshTick : 0;
  const isPaused = hidden || (pauseWhenGlobalPaused && globalPaused);

  return useMemo(
    () => ({
      hidden,
      globalPaused,
      isPaused,
      refreshTick,
    }),
    [globalPaused, hidden, isPaused, refreshTick],
  );
}
