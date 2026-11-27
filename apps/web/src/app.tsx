import { useCallback, useEffect, useMemo, useState } from 'react';
import { PanelLeft } from 'lucide-react';
import { ShellView, useShellNavigation } from './features/shell';
import { NotFoundPage, RunDetailPage, RunIndexPage } from './pages';
import { useRouter } from './router';
import { PollingProvider, ProjectsProvider, RunCatalogProvider } from './state';

interface AppRouteSwitchProps {
  readonly mobileSidebar: {
    readonly open: boolean;
    readonly onClose: () => void;
  };
}

function AppRouteSwitch({ mobileSidebar }: AppRouteSwitchProps) {
  const { route } = useRouter();

  switch (route.target.kind) {
    case 'runs':
      return <RunIndexPage />;
    case 'run':
      return (
        <RunDetailPage
          runId={route.target.runId}
          attemptId={null}
          mobileSidebar={mobileSidebar}
        />
      );
    case 'attempt':
      return (
        <RunDetailPage
          runId={route.target.runId}
          attemptId={route.target.attemptId}
          mobileSidebar={mobileSidebar}
        />
      );
    case 'not_found':
      return <NotFoundPage pathname={route.target.pathname} />;
    default: {
      const _exhaustive: never = route.target;
      return _exhaustive;
    }
  }
}

function AppShellLayout() {
  const { route, push } = useRouter();
  const { header, callbacks } = useShellNavigation();
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const isDetailRoute =
    route.target.kind === 'run' || route.target.kind === 'attempt';

  useEffect(() => {
    if (!isDetailRoute) {
      setMobileSidebarOpen(false);
    }
  }, [isDetailRoute]);

  const effectiveMobileSidebarOpen = isDetailRoute && mobileSidebarOpen;

  const handleToggleMobileSidebar = useCallback(() => {
    setMobileSidebarOpen((prev) => !prev);
  }, []);

  const handleCloseMobileSidebar = useCallback(() => {
    setMobileSidebarOpen(false);
  }, []);

  const mobileSidebar = useMemo(
    () => ({
      open: effectiveMobileSidebarOpen,
      onClose: handleCloseMobileSidebar,
    }),
    [effectiveMobileSidebarOpen, handleCloseMobileSidebar],
  );

  const leadingSlot = isDetailRoute ? (
    <button
      type="button"
      aria-label="打开运行目录"
      title="打开运行目录"
      aria-expanded={effectiveMobileSidebarOpen}
      onClick={handleToggleMobileSidebar}
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm border border-border-default bg-surface text-ink-primary transition-colors hover:bg-surface-hover lg:hidden cursor-pointer"
    >
      <PanelLeft aria-hidden="true" className="h-4 w-4 text-accent" />
    </button>
  ) : undefined;

  return (
    <ShellView
      header={header}
      callbacks={callbacks}
      leadingSlot={leadingSlot}
      onNavigate={push}
    >
      <AppRouteSwitch mobileSidebar={mobileSidebar} />
    </ShellView>
  );
}

/** 可测试根组件：挂载共享 Providers、壳层与三条直达路由分发，不含 CSS/字体与 DOM 根挂载副作用。 */
export function App() {
  return (
    <PollingProvider>
      <ProjectsProvider>
        <RunCatalogProvider>
          <AppShellLayout />
        </RunCatalogProvider>
      </ProjectsProvider>
    </PollingProvider>
  );
}
