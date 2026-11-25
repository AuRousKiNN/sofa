import { ShellView, useShellNavigation } from './features/shell';
import { NotFoundPage, RunDetailPage, RunIndexPage } from './pages';
import { useRouter } from './router';
import { PollingProvider, ProjectsProvider, RunCatalogProvider } from './state';

function AppRouteSwitch() {
  const { route } = useRouter();

  switch (route.target.kind) {
    case 'runs':
      return <RunIndexPage />;
    case 'run':
      return <RunDetailPage runId={route.target.runId} attemptId={null} />;
    case 'attempt':
      return (
        <RunDetailPage
          runId={route.target.runId}
          attemptId={route.target.attemptId}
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
  const { push } = useRouter();
  const { header, callbacks } = useShellNavigation();

  return (
    <ShellView header={header} callbacks={callbacks} onNavigate={push}>
      <AppRouteSwitch />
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
