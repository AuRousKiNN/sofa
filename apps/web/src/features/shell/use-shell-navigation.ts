import { useCallback, useMemo, useState } from 'react';
import { isApiError } from '../../api';
import type { Project, ProjectIdentity } from '../../api';
import {
  formatClockTime,
  formatDurationMs,
  truncatePathMiddle,
} from '../../domain';
import { useRouter } from '../../router';
import { usePollingControl, useProjects } from '../../state';
import type { PollingStatus } from '../../state';
import type {
  CheckoutFilterViewModel,
  CrossProjectCheckoutBanner,
  PollingPillViewModel,
  ProjectComboboxGroup,
  ProjectComboboxOption,
  ShellCallbacks,
  ShellHeaderViewModel,
} from './contracts';

const POLLING_STATUS_LABELS: Readonly<Record<PollingStatus, string>> = {
  live: '实时观测',
  idle: '空闲轮询',
  paused: '已暂停',
};

function formatPollingIntervalLabel(
  status: PollingStatus,
  activeIntervalMs: number | null,
): string {
  if (status === 'paused') return '已暂停';
  if (activeIntervalMs === null) return '待机';
  return formatDurationMs(activeIntervalMs);
}

function formatProjectsError(error: unknown): string | null {
  if (error === null || error === undefined) return null;
  if (isApiError(error)) return error.message;
  if (error instanceof Error) return error.message;
  return '加载项目列表失败';
}

function matchesProjectSearch(project: Project, needle: string): boolean {
  if (!needle) return true;
  return project.id.toLowerCase().includes(needle);
}

function toComboboxOption(
  project: Project,
  selectedProject: ProjectIdentity | null,
  href: string,
): ProjectComboboxOption {
  const selected =
    selectedProject !== null &&
    selectedProject.kind === project.kind &&
    selectedProject.id === project.id;

  return {
    key: `${project.kind}:${project.id}`,
    kind: project.kind,
    id: project.id,
    label: project.id,
    typeLabel: project.kind === 'explicit' ? '项目' : '路径',
    runCount: project.runCount,
    selected,
    href,
  };
}

export interface UseShellNavigationResult {
  readonly header: ShellHeaderViewModel;
  readonly callbacks: ShellCallbacks;
}

/**
 * 壳层导航无头状态编排 Hook：
 * - 汇总 explicit / checkout 分组项目并支持即时关键字过滤（保留大小写与合法空格）
 * - 选中多工作区（>=2）显式项目时派生工作区子筛选
 * - 识别仅含 ?checkout= 的旧链接并派生跨项目路径历史横幅与清除回调
 * - 透出顶栏全局轮询状态与暂停/刷新控制
 */
export function useShellNavigation(): UseShellNavigationResult {
  const { route, hrefFor, push } = useRouter();
  const {
    projects,
    explicitProjects,
    checkoutProjects,
    findProject,
    loading: projectsLoading,
    error: projectsRawError,
  } = useProjects();
  const pollingControl = usePollingControl();

  const [projectSearch, setProjectSearch] = useState<string>('');

  const activeServer = route.query.valid ? route.query.server : null;
  const selectedProject = activeServer?.project ?? null;
  const activeCheckout = activeServer?.checkout ?? null;

  const homeHref = useMemo(() => hrefFor({ kind: 'runs' }), [hrefFor]);

  const allProjectsHref = useMemo(
    () =>
      hrefFor(
        { kind: 'runs' },
        { server: { project: null, checkout: null, page: 1 } },
      ),
    [hrefFor],
  );

  const crossProjectCheckout =
    useMemo<CrossProjectCheckoutBanner | null>(() => {
      if (selectedProject !== null || activeCheckout === null) return null;
      return {
        title: '路径历史（跨项目）',
        checkout: activeCheckout,
        displayPath: truncatePathMiddle(activeCheckout, 56),
        clearHref: allProjectsHref,
      };
    }, [activeCheckout, allProjectsHref, selectedProject]);

  const projectGroups = useMemo<readonly ProjectComboboxGroup[]>(() => {
    const needle = projectSearch.toLowerCase();
    const groups: ProjectComboboxGroup[] = [];

    const filteredExplicit = explicitProjects
      .filter((item) => matchesProjectSearch(item, needle))
      .map((item) =>
        toComboboxOption(
          item,
          selectedProject,
          hrefFor(
            { kind: 'runs' },
            {
              server: {
                project: { kind: item.kind, id: item.id },
                checkout: null,
                page: 1,
              },
            },
          ),
        ),
      );

    if (filteredExplicit.length > 0) {
      groups.push({
        kind: 'explicit',
        label: '显式项目',
        options: filteredExplicit,
      });
    }

    const filteredCheckout = checkoutProjects
      .filter((item) => matchesProjectSearch(item, needle))
      .map((item) =>
        toComboboxOption(
          item,
          selectedProject,
          hrefFor(
            { kind: 'runs' },
            {
              server: {
                project: { kind: item.kind, id: item.id },
                checkout: null,
                page: 1,
              },
            },
          ),
        ),
      );

    if (filteredCheckout.length > 0) {
      groups.push({
        kind: 'checkout',
        label: '按路径单列',
        options: filteredCheckout,
      });
    }

    return groups;
  }, [
    checkoutProjects,
    explicitProjects,
    hrefFor,
    projectSearch,
    selectedProject,
  ]);

  const matchedProjectCount = useMemo(
    () => projectGroups.reduce((sum, group) => sum + group.options.length, 0),
    [projectGroups],
  );

  const checkoutFilter = useMemo<CheckoutFilterViewModel | null>(() => {
    if (!selectedProject || selectedProject.kind !== 'explicit') return null;
    const projectRecord = findProject(selectedProject);
    if (!projectRecord || projectRecord.checkouts.length < 2) return null;

    const allHref = hrefFor(
      { kind: 'runs' },
      { server: { project: selectedProject, checkout: null, page: 1 } },
    );

    return {
      projectId: projectRecord.id,
      selectedCheckout: activeCheckout,
      allHref,
      options: projectRecord.checkouts.map((entry) => ({
        checkout: entry.checkout,
        label: truncatePathMiddle(entry.checkout),
        fullPath: entry.checkout,
        runCount: entry.runCount,
        selected: activeCheckout === entry.checkout,
        href: hrefFor(
          { kind: 'runs' },
          {
            server: {
              project: selectedProject,
              checkout: entry.checkout,
              page: 1,
            },
          },
        ),
      })),
    };
  }, [activeCheckout, findProject, hrefFor, selectedProject]);

  const selectedProjectLabel = useMemo(() => {
    if (selectedProject !== null) return selectedProject.id;
    if (crossProjectCheckout !== null) {
      return `路径历史 · ${crossProjectCheckout.displayPath}`;
    }
    return '全部项目';
  }, [crossProjectCheckout, selectedProject]);

  const polling = useMemo<PollingPillViewModel>(() => {
    const lastUpdatedLabel =
      pollingControl.lastUpdatedAt !== null
        ? formatClockTime(new Date(pollingControl.lastUpdatedAt).toISOString())
        : '尚未更新';
    return {
      status: pollingControl.status,
      statusLabel: POLLING_STATUS_LABELS[pollingControl.status],
      activeIntervalMs: pollingControl.activeIntervalMs,
      intervalLabel: formatPollingIntervalLabel(
        pollingControl.status,
        pollingControl.activeIntervalMs,
      ),
      lastUpdatedAt: pollingControl.lastUpdatedAt,
      lastUpdatedLabel,
      paused: pollingControl.paused,
      hidden: pollingControl.hidden,
    };
  }, [
    pollingControl.activeIntervalMs,
    pollingControl.hidden,
    pollingControl.lastUpdatedAt,
    pollingControl.paused,
    pollingControl.status,
  ]);

  const onProjectSearchChange = useCallback((search: string) => {
    setProjectSearch(search);
  }, []);

  const onSelectProject = useCallback(
    (project: ProjectIdentity | null) => {
      push(
        hrefFor(
          { kind: 'runs' },
          { server: { project, checkout: null, page: 1 } },
        ),
      );
    },
    [hrefFor, push],
  );

  const onSelectCheckout = useCallback(
    (checkout: string | null) => {
      push(hrefFor({ kind: 'runs' }, { server: { checkout, page: 1 } }));
    },
    [hrefFor, push],
  );

  const onClearCheckoutHistory = useCallback(() => {
    push(allProjectsHref);
  }, [allProjectsHref, push]);

  const onRefresh = useCallback(() => {
    pollingControl.triggerRefresh();
  }, [pollingControl]);

  const onTogglePaused = useCallback(() => {
    pollingControl.togglePaused();
  }, [pollingControl]);

  const projectsError = useMemo(
    () => formatProjectsError(projectsRawError),
    [projectsRawError],
  );

  const header = useMemo<ShellHeaderViewModel>(
    () => ({
      homeHref,
      allProjectsHref,
      allProjectsSelected:
        selectedProject === null && crossProjectCheckout === null,
      selectedProject,
      selectedProjectLabel,
      projectSearch,
      projectGroups,
      totalProjectCount: projects.length,
      matchedProjectCount,
      projectsLoading,
      projectsError,
      checkoutFilter,
      crossProjectCheckout,
      polling,
    }),
    [
      allProjectsHref,
      checkoutFilter,
      crossProjectCheckout,
      homeHref,
      matchedProjectCount,
      polling,
      projectGroups,
      projectSearch,
      projects.length,
      projectsError,
      projectsLoading,
      selectedProject,
      selectedProjectLabel,
    ],
  );

  const callbacks = useMemo<ShellCallbacks>(
    () => ({
      onProjectSearchChange,
      onSelectProject,
      onSelectCheckout,
      onClearCheckoutHistory,
      onRefresh,
      onTogglePaused,
    }),
    [
      onClearCheckoutHistory,
      onProjectSearchChange,
      onRefresh,
      onSelectCheckout,
      onSelectProject,
      onTogglePaused,
    ],
  );

  return { header, callbacks };
}
