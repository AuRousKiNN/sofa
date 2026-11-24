import { createContext, useCallback, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { fetchRuns } from '../api';
import type { RunsPageResponse } from '../api';
import { useRouter } from '../router';
import { usePolling } from './use-polling';

const LIVE_RUNS_POLL_MS = 1500;
const IDLE_RUNS_POLL_MS = 10_000;

export interface RunCatalogContextValue {
  runsPage: RunsPageResponse | null;
  invalidQueryIssues: readonly string[];
  loading: boolean;
  error: unknown;
  refresh: () => void;
}

const RunCatalogContext = createContext<RunCatalogContextValue | null>(null);

export function RunCatalogProvider({ children }: { children: ReactNode }) {
  const { route } = useRouter();
  const queryValid = route.query.valid;
  const serverFilter = route.query.server;
  const projectKind = serverFilter.project?.kind ?? null;
  const projectId = serverFilter.project?.id ?? null;
  const checkout = serverFilter.checkout;
  const page = serverFilter.page;
  const pageSize = serverFilter.pageSize;

  const fetcher = useCallback(
    (signal: AbortSignal): Promise<RunsPageResponse> =>
      fetchRuns(
        {
          page,
          pageSize,
          project:
            projectKind !== null && projectId !== null
              ? { kind: projectKind, id: projectId }
              : null,
          checkout,
        },
        signal,
      ),
    [checkout, page, pageSize, projectId, projectKind],
  );

  const resolveCatalogInterval = useCallback(
    (current: RunsPageResponse | null): number =>
      current?.runs.some((run) => run.status === 'running')
        ? LIVE_RUNS_POLL_MS
        : IDLE_RUNS_POLL_MS,
    [],
  );

  const { data, error, loading, refresh } = usePolling<RunsPageResponse>({
    enabled: queryValid,
    intervalMs: resolveCatalogInterval,
    fetcher,
    resetOnFetcherChange: true,
  });

  const invalidQueryIssues = useMemo<readonly string[]>(
    () => (route.query.valid ? [] : route.query.issues),
    [route.query],
  );

  const value = useMemo<RunCatalogContextValue>(
    () => ({
      runsPage: queryValid ? data : null,
      invalidQueryIssues,
      loading: queryValid ? loading : false,
      error: queryValid ? error : null,
      refresh,
    }),
    [data, error, invalidQueryIssues, loading, queryValid, refresh],
  );

  return (
    <RunCatalogContext.Provider value={value}>
      {children}
    </RunCatalogContext.Provider>
  );
}

export function useRunCatalog(): RunCatalogContextValue {
  const ctx = useContext(RunCatalogContext);
  if (!ctx) {
    throw new Error('useRunCatalog 必须在 RunCatalogProvider 内使用');
  }
  return ctx;
}
