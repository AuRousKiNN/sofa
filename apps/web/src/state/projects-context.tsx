import { createContext, useCallback, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { fetchProjects } from '../api';
import type { Project, ProjectIdentity, ProjectsResponse } from '../api';
import { usePolling } from './use-polling';

const IDLE_PROJECTS_POLL_MS = 10_000;

export interface ProjectsContextValue {
  projects: readonly Project[];
  explicitProjects: readonly Project[];
  checkoutProjects: readonly Project[];
  findProject: (identity: ProjectIdentity) => Project | null;
  loading: boolean;
  error: unknown;
  refresh: () => void;
}

const ProjectsContext = createContext<ProjectsContextValue | null>(null);

export function ProjectsProvider({ children }: { children: ReactNode }) {
  const fetcher = useCallback(
    (signal: AbortSignal): Promise<ProjectsResponse> => fetchProjects(signal),
    [],
  );

  const { data, error, loading, refresh } = usePolling<ProjectsResponse>({
    intervalMs: IDLE_PROJECTS_POLL_MS,
    fetcher,
  });

  const projects = useMemo<readonly Project[]>(
    () => data?.projects ?? [],
    [data],
  );

  const explicitProjects = useMemo<readonly Project[]>(
    () => projects.filter((item) => item.kind === 'explicit'),
    [projects],
  );

  const checkoutProjects = useMemo<readonly Project[]>(
    () => projects.filter((item) => item.kind === 'checkout'),
    [projects],
  );

  const findProject = useCallback(
    (identity: ProjectIdentity): Project | null =>
      projects.find(
        (item) => item.kind === identity.kind && item.id === identity.id,
      ) ?? null,
    [projects],
  );

  const value = useMemo<ProjectsContextValue>(
    () => ({
      projects,
      explicitProjects,
      checkoutProjects,
      findProject,
      loading,
      error,
      refresh,
    }),
    [
      checkoutProjects,
      error,
      explicitProjects,
      findProject,
      loading,
      projects,
      refresh,
    ],
  );

  return (
    <ProjectsContext.Provider value={value}>
      {children}
    </ProjectsContext.Provider>
  );
}

export function useProjects(): ProjectsContextValue {
  const ctx = useContext(ProjectsContext);
  if (!ctx) {
    throw new Error('useProjects 必须在 ProjectsProvider 内使用');
  }
  return ctx;
}
