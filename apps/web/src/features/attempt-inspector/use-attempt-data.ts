import { useCallback, useMemo, useRef } from 'react';
import {
  fetchAttemptDetail,
  fetchRunEvents,
  isAbortError,
  isApiError,
} from '../../api';
import type { AttemptDetailResponse, EventRow } from '../../api';
import { usePolling } from '../../state';
import type { AttemptDataLookupState } from './contracts';

const EVENTS_DRAIN_PAGE_LIMIT = 100;
const MAX_EVENT_DRAIN_PAGES = 500;
const RUNNING_POLL_INTERVAL_MS = 1500;
const UNAVAILABLE_RETRY_INTERVAL_MS = 6000;

interface AttemptDataSnapshot {
  readonly attemptId: string;
  readonly detail: AttemptDetailResponse;
  readonly events: readonly EventRow[];
  readonly eventsDrained: boolean;
}

interface EventsDrainCache {
  readonly attemptKey: string;
  cursor: number;
  readonly eventsById: Map<number, EventRow>;
  drained: boolean;
}

export interface UseAttemptDataOptions {
  readonly runId: string;
  readonly attemptId: string | null;
}

export interface UseAttemptDataResult {
  readonly lookup: AttemptDataLookupState;
  readonly refresh: () => void;
}

function createEmptyCache(attemptKey: string): EventsDrainCache {
  return {
    attemptKey,
    cursor: 0,
    eventsById: new Map<number, EventRow>(),
    drained: false,
  };
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return '加载阶段尝试详情失败';
}

/**
 * 阶段尝试详情与事件游标分页排干 Hook：
 * - 切换 runId / attemptId 时通过 usePolling 立即中止在途请求并重置缓存游标
 * - 含事件的尝试按 limit=100 循环排干直至 hasMore === false，确保 Tab 计数与失败徽章准确
 * - 终结态（completed / interrupted）且事件排干后自动停止轮询
 * - 运行中尝试复用 1500ms 自适应轮询并响应全局暂停、后台隐藏与手动刷新
 */
export function useAttemptData({
  runId,
  attemptId,
}: UseAttemptDataOptions): UseAttemptDataResult {
  const attemptKey = attemptId !== null ? `${runId}::${attemptId}` : '';
  const cacheRef = useRef<EventsDrainCache>(createEmptyCache(attemptKey));
  const lastErrorRef = useRef<{
    readonly attemptKey: string;
    readonly error: unknown;
  } | null>(null);

  const fetcher = useCallback(
    async (signal: AbortSignal): Promise<AttemptDataSnapshot> => {
      if (attemptId === null) {
        throw new Error('缺少阶段尝试标识');
      }
      const currentKey = `${runId}::${attemptId}`;
      if (cacheRef.current.attemptKey !== currentKey) {
        cacheRef.current = createEmptyCache(currentKey);
      }

      try {
        const detail = await fetchAttemptDetail(runId, attemptId, signal);
        signal.throwIfAborted();

        const cache =
          cacheRef.current.attemptKey === currentKey
            ? cacheRef.current
            : createEmptyCache(currentKey);
        cacheRef.current = cache;

        for (let pageIdx = 0; pageIdx < MAX_EVENT_DRAIN_PAGES; pageIdx += 1) {
          const page = await fetchRunEvents(
            {
              runId,
              attemptId,
              after: cache.cursor,
              limit: EVENTS_DRAIN_PAGE_LIMIT,
            },
            signal,
          );
          signal.throwIfAborted();

          for (const event of page.events) {
            cache.eventsById.set(event.id, event);
          }
          if (page.nextCursor > cache.cursor) {
            cache.cursor = page.nextCursor;
          }
          if (!page.hasMore) {
            cache.drained = true;
            break;
          }
          cache.drained = false;
        }

        const events = [...cache.eventsById.values()].sort(
          (a, b) => a.id - b.id,
        );
        lastErrorRef.current = null;
        return {
          attemptId,
          detail,
          events,
          eventsDrained: cache.drained,
        };
      } catch (cause) {
        if (!isAbortError(cause) && !signal.aborted) {
          lastErrorRef.current = { attemptKey: currentKey, error: cause };
        }
        throw cause;
      }
    },
    [attemptId, runId],
  );

  const intervalResolver = useCallback(
    (snapshot: AttemptDataSnapshot | null): number | false => {
      if (attemptId === null) return false;
      const currentKey = `${runId}::${attemptId}`;
      const recordedError =
        lastErrorRef.current?.attemptKey === currentKey
          ? lastErrorRef.current.error
          : null;

      if (recordedError !== null) {
        if (isApiError(recordedError)) {
          if (
            recordedError.kind === 'not_found' ||
            recordedError.kind === 'bad_request'
          ) {
            return false;
          }
          if (recordedError.kind === 'unavailable') {
            return UNAVAILABLE_RETRY_INTERVAL_MS;
          }
        }
        return false;
      }

      if (snapshot === null || snapshot.attemptId !== attemptId) {
        return RUNNING_POLL_INTERVAL_MS;
      }

      if (
        snapshot.detail.attempt.status === 'running' ||
        !snapshot.eventsDrained
      ) {
        return RUNNING_POLL_INTERVAL_MS;
      }

      return false;
    },
    [attemptId, runId],
  );

  const { data, error, loading, refresh } = usePolling<AttemptDataSnapshot>({
    enabled: attemptId !== null,
    intervalMs: intervalResolver,
    fetcher,
    resetOnFetcherChange: true,
  });

  const lookup = useMemo<AttemptDataLookupState>(() => {
    if (attemptId === null) {
      return { status: 'idle' };
    }

    if (
      isApiError(error) &&
      error.kind === 'not_found' &&
      error.code === 'attempt_not_found'
    ) {
      return {
        status: 'not-found',
        message: error.message,
      };
    }

    const activeSnapshot =
      data !== null && data.attemptId === attemptId ? data : null;

    if (activeSnapshot !== null) {
      return {
        status: 'ready',
        detail: activeSnapshot.detail,
        events: activeSnapshot.events,
        eventsDrained: activeSnapshot.eventsDrained,
        refreshing: loading,
      };
    }

    if (error !== null) {
      return {
        status: 'error',
        code: isApiError(error) ? error.code : 'unknown_error',
        kind: isApiError(error) ? error.kind : 'unknown',
        message: formatErrorMessage(error),
      };
    }

    return { status: 'loading' };
  }, [attemptId, data, error, loading]);

  return { lookup, refresh };
}
