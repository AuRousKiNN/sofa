import { useRunIndex, RunIndexView } from '../features/run-index';
import { useRouter } from '../router';

/** `/` 运行列表页薄路由编排。 */
export function RunIndexPage() {
  const { push } = useRouter();
  const { viewModel, callbacks } = useRunIndex();

  return (
    <RunIndexView
      viewModel={viewModel}
      callbacks={callbacks}
      onNavigate={push}
    />
  );
}
