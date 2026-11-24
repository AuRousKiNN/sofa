import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { compileFunction } from 'node:vm';
import { build } from 'esbuild';
import * as react from 'react';
import * as reactDom from 'react-dom';
import * as reactDomClient from 'react-dom/client';
import * as reactJsxRuntime from 'react/jsx-runtime';
import * as zod from 'zod';
import { Window } from 'happy-dom';
import { openHistory } from '../dist/modules/history/index.js';
import { serveHistory } from '../dist/modules/web/index.js';

const externals = new Map<string, unknown>([
  ['react', react],
  ['react/jsx-runtime', reactJsxRuntime],
  ['react-dom', reactDom],
  ['react-dom/client', reactDomClient],
  ['zod', zod],
]);

async function loadCombinedWebModules<T>(
  entries: Record<string, string>,
): Promise<T> {
  const contents = Object.entries(entries)
    .map(
      ([key, filePath]) =>
        `export * as ${key} from ${JSON.stringify(resolve(filePath))};`,
    )
    .join('\n');
  const result = await build({
    stdin: {
      contents,
      resolveDir: resolve('.'),
      loader: 'ts',
    },
    write: false,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: [...externals.keys()],
  });
  const output = result.outputFiles[0];
  assert.ok(output, 'expected combined bundled output');
  const fn = compileFunction(output.text, ['require', 'module', 'exports']) as (
    load: (specifier: string) => unknown,
    module: { exports: unknown },
    exports: unknown,
  ) => void;
  const mod: { exports: unknown } = { exports: {} };
  fn(
    (specifier: string) => {
      assert.ok(externals.has(specifier), `未声明的测试外部依赖: ${specifier}`);
      return externals.get(specifier);
    },
    mod,
    mod.exports,
  );
  return mod.exports as T;
}

async function startTestServer(
  t: TestContext,
  databasePath: string,
): Promise<string> {
  const controller = new AbortController();
  let url = '';
  const running = serveHistory({
    databasePath,
    port: 0,
    signal: controller.signal,
    ready: (resolvedUrl) => {
      url = resolvedUrl;
    },
  });
  t.after(async () => {
    controller.abort();
    await running;
  });
  const deadline = Date.now() + 3000;
  while (!url && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(url, 'server should become ready');
  return url;
}

function withBaseFetch(
  t: TestContext,
  baseUrl: string,
): { requestedPaths: string[] } {
  const requestedPaths: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const reqUrl =
      typeof input === 'string'
        ? new URL(input, baseUrl)
        : input instanceof URL
          ? input
          : new URL(input.url, baseUrl);
    requestedPaths.push(`${reqUrl.pathname}${reqUrl.search}`);
    return originalFetch(reqUrl, init);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  return { requestedPaths };
}

function withHappyDom(
  t: TestContext,
  initialUrl: string,
): {
  dom: Window;
  mount: (element: react.ReactNode) => unknown;
} {
  const dom = new Window({ url: initialUrl });
  const keys = [
    'window',
    'document',
    'navigator',
    'location',
    'history',
    'PopStateEvent',
    'Event',
    'MouseEvent',
    'HTMLElement',
    'Element',
    'Node',
  ] as const;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: Reflect.get(dom, key),
    });
  }
  const previousAct = Object.getOwnPropertyDescriptor(
    globalThis,
    'IS_REACT_ACT_ENVIRONMENT',
  );
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    writable: true,
    value: true,
  });

  const roots: reactDomClient.Root[] = [];
  t.after(() => {
    for (const root of roots.reverse()) {
      react.act(() => {
        root.unmount();
      });
    }
    void dom.close();
    for (const key of keys) {
      const desc = previous.get(key);
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
    if (previousAct) {
      Object.defineProperty(
        globalThis,
        'IS_REACT_ACT_ENVIRONMENT',
        previousAct,
      );
    } else {
      Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    }
  });

  const mount = (element: react.ReactNode) => {
    const container = dom.document.createElement('div');
    dom.document.body.appendChild(container);
    const root = reactDomClient.createRoot(container);
    roots.push(root);
    react.act(() => {
      root.render(element);
    });
    return container;
  };

  return { dom, mount };
}

interface StateModule {
  PollingProvider: react.ComponentType<{ children?: react.ReactNode }>;
  ProjectsProvider: react.ComponentType<{ children?: react.ReactNode }>;
  RunCatalogProvider: react.ComponentType<{ children?: react.ReactNode }>;
}

interface ShellModule {
  useShellNavigation: () => {
    header: {
      homeHref: string;
      allProjectsHref: string;
      allProjectsSelected: boolean;
      selectedProject: { kind: 'explicit' | 'checkout'; id: string } | null;
      selectedProjectLabel: string;
      projectSearch: string;
      projectGroups: Array<{
        kind: 'explicit' | 'checkout';
        label: string;
        options: Array<{
          key: string;
          kind: 'explicit' | 'checkout';
          id: string;
          label: string;
          typeLabel: string;
          runCount: number;
          selected: boolean;
          href: string;
        }>;
      }>;
      checkoutFilter: {
        projectId: string;
        selectedCheckout: string | null;
        allHref: string;
        options: Array<{
          checkout: string;
          label: string;
          fullPath: string;
          runCount: number;
          selected: boolean;
          href: string;
        }>;
      } | null;
      crossProjectCheckout: {
        title: string;
        checkout: string;
        displayPath: string;
        clearHref: string;
      } | null;
      polling: {
        status: 'live' | 'idle' | 'paused';
        activeIntervalMs: number | null;
        lastUpdatedAt: number | null;
        paused: boolean;
        hidden: boolean;
      };
    };
    callbacks: {
      onProjectSearchChange: (search: string) => void;
      onSelectProject: (
        project: { kind: 'explicit' | 'checkout'; id: string } | null,
      ) => void;
      onSelectCheckout: (checkout: string | null) => void;
      onClearCheckoutHistory: () => void;
      onRefresh: () => void;
      onTogglePaused: () => void;
    };
  };
}

await test('L4 shell：项目分组、大小写与末尾空格保留、多工作区子筛选、?checkout= 跨项目横幅与切换重置规则', async (t) => {
  const { state, shell } = await loadCombinedWebModules<{
    state: StateModule;
    shell: ShellModule;
  }>({
    state: 'apps/web/src/state/index.ts',
    shell: 'apps/web/src/features/shell/index.ts',
  });

  const root = mkdtempSync(join(tmpdir(), 'sofa-web-shell-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');
  const history = openHistory(dbPath);
  const longWorktreeA =
    '/Users/developer/workspaces/very-long-monorepo-name/worktrees/feature-auth-alpha';
  const longWorktreeB =
    '/Users/developer/workspaces/very-long-monorepo-name/worktrees/feature-billing-beta';
  try {
    // 显式项目 Shop（2 个工作区），区分大小写与 Shop / shop
    history.start({
      runId: 'r-shop-1',
      executionId: 'e-shop-1',
      checkout: longWorktreeA,
      project: 'Shop',
      workflow: 'build',
      request: { version: 2, text: 'Auth' },
      config: {},
      specification: null,
    });
    history.finish({
      runId: 'r-shop-1',
      executionId: 'e-shop-1',
      status: 'completed',
      result: null,
      error: null,
      cleanupErrors: [],
    });
    history.start({
      runId: 'r-shop-2',
      executionId: 'e-shop-2',
      checkout: longWorktreeB,
      project: 'Shop',
      workflow: 'build',
      request: { version: 2, text: 'Billing' },
      config: {},
      specification: null,
    });
    history.finish({
      runId: 'r-shop-2',
      executionId: 'e-shop-2',
      status: 'completed',
      result: null,
      error: null,
      cleanupErrors: [],
    });
    // 仅 1 个工作区的显式项目 shop（小写）
    history.start({
      runId: 'r-lower-1',
      executionId: 'e-lower-1',
      checkout: '/repo/shop-single',
      project: 'shop',
      workflow: 'scout',
      request: { version: 2, text: 'Scout' },
      config: {},
      specification: null,
    });
    history.finish({
      runId: 'r-lower-1',
      executionId: 'e-lower-1',
      status: 'completed',
      result: null,
      error: null,
      cleanupErrors: [],
    });
    // 按路径单列项目，含末尾空格
    history.start({
      runId: 'r-space-1',
      executionId: 'e-space-1',
      checkout: '/removed/shop ',
      project: null,
      workflow: 'quality',
      request: { version: 2, text: 'Trailing space path' },
      config: {},
      specification: null,
    });
    history.finish({
      runId: 'r-space-1',
      executionId: 'e-space-1',
      status: 'completed',
      result: null,
      error: null,
      cleanupErrors: [],
    });
  } finally {
    history.close();
  }

  const baseUrl = await startTestServer(t, dbPath);
  withBaseFetch(t, baseUrl);
  const { dom, mount } = withHappyDom(
    t,
    `${baseUrl}/?checkout=${encodeURIComponent('/removed/shop ')}&page=3&pageSize=50`,
  );

  const latestShell: {
    current: ReturnType<ShellModule['useShellNavigation']> | null;
  } = { current: null };
  function Probe() {
    latestShell.current = shell.useShellNavigation();
    return react.createElement('div', null, 'shell-probe');
  }

  mount(
    react.createElement(
      state.PollingProvider,
      null,
      react.createElement(
        state.ProjectsProvider,
        null,
        react.createElement(
          state.RunCatalogProvider,
          null,
          react.createElement(Probe),
        ),
      ),
    ),
  );

  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

  // 1. 识别仅带 ?checkout= 的跨项目路径历史横幅并保留末尾空格
  assert.ok(latestShell.current?.header.crossProjectCheckout);
  assert.equal(
    latestShell.current.header.crossProjectCheckout.title,
    '路径历史（跨项目）',
  );
  assert.equal(
    latestShell.current.header.crossProjectCheckout.checkout,
    '/removed/shop ',
  );
  assert.equal(latestShell.current.header.allProjectsSelected, false);

  // 2. 项目分组（explicit / checkout）、类型标签、计数与大小写/末尾空格保留
  const explicitGroup = latestShell.current.header.projectGroups.find(
    (g) => g.kind === 'explicit',
  );
  const checkoutGroup = latestShell.current.header.projectGroups.find(
    (g) => g.kind === 'checkout',
  );
  assert.ok(explicitGroup);
  assert.ok(checkoutGroup);
  assert.deepEqual(
    explicitGroup.options.map((o) => ({
      id: o.id,
      typeLabel: o.typeLabel,
      runCount: o.runCount,
    })),
    [
      { id: 'Shop', typeLabel: '项目', runCount: 2 },
      { id: 'shop', typeLabel: '项目', runCount: 1 },
    ],
  );
  assert.deepEqual(
    checkoutGroup.options.map((o) => ({
      id: o.id,
      typeLabel: o.typeLabel,
      runCount: o.runCount,
    })),
    [{ id: '/removed/shop ', typeLabel: '路径', runCount: 1 }],
  );

  // 3. 关键字即时过滤
  react.act(() => {
    latestShell.current!.callbacks.onProjectSearchChange('/removed/shop ');
  });
  assert.equal(latestShell.current.header.projectGroups.length, 1);
  assert.equal(
    latestShell.current.header.projectGroups[0]?.options[0]?.id,
    '/removed/shop ',
  );
  react.act(() => {
    latestShell.current!.callbacks.onProjectSearchChange('');
  });

  // 4. 清除跨项目路径历史回到全部项目，清空 checkout 且重置 page=1（保留 pageSize=50）
  react.act(() => {
    latestShell.current!.callbacks.onClearCheckoutHistory();
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  assert.equal(latestShell.current.header.crossProjectCheckout, null);
  assert.equal(latestShell.current.header.allProjectsSelected, true);
  assert.equal(dom.window.location.search, '?pageSize=50');

  // 5. 选中含 >=2 工作区的显式项目 Shop，派生工作区子筛选（中间截断 label + 完整 fullPath）
  react.act(() => {
    latestShell.current!.callbacks.onSelectProject({
      kind: 'explicit',
      id: 'Shop',
    });
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  assert.equal(
    dom.window.location.search,
    '?projectKind=explicit&project=Shop&pageSize=50',
  );
  assert.ok(latestShell.current.header.checkoutFilter);
  assert.equal(
    latestShell.current.header.checkoutFilter.selectedCheckout,
    null,
  );
  assert.equal(latestShell.current.header.checkoutFilter.options.length, 2);
  const firstCheckout = latestShell.current.header.checkoutFilter.options[0]!;
  assert.equal(firstCheckout.fullPath, longWorktreeA);
  assert.ok(firstCheckout.label.includes('…'));

  // 选中单一工作区，再切换回单工作区项目 shop：应清空 checkout、重置 page=1 保留 pageSize=50，且 checkoutFilter 为 null
  react.act(() => {
    latestShell.current!.callbacks.onSelectCheckout(longWorktreeA);
  });
  assert.ok(
    new URLSearchParams(dom.window.location.search).get('checkout') ===
      longWorktreeA,
  );

  react.act(() => {
    latestShell.current!.callbacks.onSelectProject({
      kind: 'explicit',
      id: 'shop',
    });
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  assert.equal(
    dom.window.location.search,
    '?projectKind=explicit&project=shop&pageSize=50',
  );
  assert.equal(latestShell.current.header.checkoutFilter, null);

  // 6. 顶栏轮询胶囊状态与暂停/恢复控制
  assert.equal(latestShell.current.header.polling.paused, false);
  assert.ok(latestShell.current.header.polling.lastUpdatedAt !== null);
  react.act(() => {
    latestShell.current!.callbacks.onTogglePaused();
  });
  assert.equal(latestShell.current.header.polling.paused, true);
  assert.equal(latestShell.current.header.polling.status, 'paused');
  react.act(() => {
    latestShell.current!.callbacks.onTogglePaused();
  });
  assert.equal(latestShell.current.header.polling.paused, false);
});

interface RunIndexModule {
  useRunIndex: () => {
    viewModel: {
      diagnostic:
        | { kind: 'ready' }
        | { kind: 'loading' }
        | { kind: 'invalid-query'; issues: string[]; resetHref: string }
        | { kind: 'history-unavailable'; message: string }
        | {
            kind: 'error';
            code: string;
            message: string;
            isBadRequest: boolean;
            resetHref: string;
          }
        | { kind: 'empty-db' }
        | { kind: 'empty-scope'; clearScopeHref: string }
        | {
            kind: 'empty-page';
            page: number;
            totalPages: number;
            total: number;
            resetPageHref: string;
          }
        | { kind: 'empty-filter' };
      refreshing: boolean;
      rows: Array<{
        id: string;
        shortId: string;
        href: string;
        workflow: string;
        status: string;
        acceptance: string;
        displayTitle: string;
        error: string | null;
        elapsedLabel: string;
        totalTokensLabel: string;
      }>;
      pagination: {
        page: number;
        pageSize: 10 | 25 | 50 | 100;
        total: number;
        totalPages: number;
        canPrevPage: boolean;
        canNextPage: boolean;
      };
      filters: {
        status: 'running' | 'completed' | 'interrupted' | null;
        acceptance: 'unknown' | 'passed' | 'failed' | null;
        workflow: string | null;
        q: string;
        workflowOptions: string[];
      };
      scope: {
        matchedCount: number;
        pageCount: number;
        totalCount: number;
        hasActiveClientFilters: boolean;
        hasActiveServerScope: boolean;
        summaryText: string;
      };
    };
    callbacks: {
      onPageChange: (page: number) => void;
      onPageSizeChange: (pageSize: 10 | 25 | 50 | 100) => void;
      onSwitchToPageSize100: () => void;
      onStatusFilterChange: (
        status: 'running' | 'completed' | 'interrupted' | null,
      ) => void;
      onAcceptanceFilterChange: (
        acceptance: 'unknown' | 'passed' | 'failed' | null,
      ) => void;
      onWorkflowFilterChange: (workflow: string | null) => void;
      onSearchQueryChange: (q: string) => void;
      onResetFilters: () => void;
      onClearScope: () => void;
      onResetToFirstPage: () => void;
      onResetInvalidQuery: () => void;
      onRefresh: () => void;
    };
  };
}

await test('L4 run-index：服务端分页与客户端筛选不重拉、作用范围计数、503/400/三级空态与自适应轮询', async (t) => {
  const { state, runIndex } = await loadCombinedWebModules<{
    state: StateModule & {
      usePollingControl: () => {
        status: 'live' | 'idle' | 'paused';
        activeIntervalMs: number | null;
        triggerRefresh: () => void;
      };
    };
    runIndex: RunIndexModule;
  }>({
    state: 'apps/web/src/state/index.ts',
    runIndex: 'apps/web/src/features/run-index/index.ts',
  });

  const root = mkdtempSync(join(tmpdir(), 'sofa-web-index-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');

  const baseUrl = await startTestServer(t, dbPath);
  const { requestedPaths } = withBaseFetch(t, baseUrl);
  const { dom, mount } = withHappyDom(t, `${baseUrl}/?page=0`);

  const latestIndex: {
    current: ReturnType<RunIndexModule['useRunIndex']> | null;
  } = { current: null };
  const latestPolling: {
    current: {
      status: 'live' | 'idle' | 'paused';
      activeIntervalMs: number | null;
      triggerRefresh: () => void;
    } | null;
  } = { current: null };

  function Probe() {
    latestIndex.current = runIndex.useRunIndex();
    latestPolling.current = state.usePollingControl();
    return react.createElement('div', null, 'index-probe');
  }

  mount(
    react.createElement(
      state.PollingProvider,
      null,
      react.createElement(
        state.ProjectsProvider,
        null,
        react.createElement(
          state.RunCatalogProvider,
          null,
          react.createElement(Probe),
        ),
      ),
    ),
  );

  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

  const getIndex = () => {
    assert.ok(latestIndex.current);
    return latestIndex.current;
  };
  const getPolling = () => {
    assert.ok(latestPolling.current);
    return latestPolling.current;
  };

  // 1. 非法 URL (?page=0) 短路，不请求 /api/runs
  assert.equal(getIndex().viewModel.diagnostic.kind, 'invalid-query');
  assert.equal(
    requestedPaths.filter((p) => p.startsWith('/api/runs')).length,
    0,
  );

  // 重置非法查询参数后，无数据库返回 503 history-unavailable
  react.act(() => {
    getIndex().callbacks.onResetInvalidQuery();
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(dom.window.location.search, '');
  assert.equal(getIndex().viewModel.diagnostic.kind, 'history-unavailable');

  // 2. 创建空数据库 -> empty-db
  const emptyHistory = openHistory(dbPath);
  emptyHistory.close();
  react.act(() => {
    getIndex().callbacks.onRefresh();
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.diagnostic.kind, 'empty-db');

  // 3. 写入 12 条运行（含 1 条 running，用于校验 1500ms 轮询与分页 pageSize=10）
  const history = openHistory(dbPath);
  try {
    for (let i = 1; i <= 12; i += 1) {
      const id = `run-${String(i).padStart(2, '0')}`;
      const execId = `exec-${i}`;
      history.start({
        runId: id,
        executionId: execId,
        checkout: i <= 6 ? '/repo/alpha' : '/repo/beta',
        project: i <= 6 ? 'Alpha' : 'Beta',
        workflow: i % 2 === 0 ? 'build' : 'scout',
        request: { version: 2, text: `Task ${i}` },
        config: {},
        specification: null,
      });
      if (i < 12) {
        history.finish({
          runId: id,
          executionId: execId,
          status: 'completed',
          result: null,
          error: null,
          cleanupErrors: [],
        });
      }
    }
  } finally {
    history.close();
  }

  react.act(() => {
    getIndex().callbacks.onRefresh();
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

  // 默认 pageSize=25，当前页含 running，轮询应为 1500ms
  assert.equal(getIndex().viewModel.diagnostic.kind, 'ready');
  assert.equal(getIndex().viewModel.pagination.pageSize, 25);
  assert.equal(getIndex().viewModel.pagination.total, 12);
  assert.equal(getPolling().activeIntervalMs, 1500);

  // 4. 切换 pageSize=10（第 1 页含 run-12 running，第 2 页不含 running -> 10000ms）
  react.act(() => {
    getIndex().callbacks.onPageSizeChange(10);
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.pagination.pageSize, 10);
  assert.equal(getIndex().viewModel.pagination.totalPages, 2);
  assert.equal(getIndex().viewModel.rows.length, 10);
  assert.equal(getPolling().activeIntervalMs, 1500);

  react.act(() => {
    getIndex().callbacks.onPageChange(2);
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.pagination.page, 2);
  assert.equal(getIndex().viewModel.rows.length, 2);
  assert.equal(getPolling().activeIntervalMs, 10_000);

  // 5. 客户端快捷筛选不透传后端、不触发 /api/runs 重拉，且计数准确
  const fetchCountBeforeFilter = requestedPaths.filter((p) =>
    p.startsWith('/api/runs'),
  ).length;
  react.act(() => {
    getIndex().callbacks.onWorkflowFilterChange('build');
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  const fetchCountAfterFilter = requestedPaths.filter((p) =>
    p.startsWith('/api/runs'),
  ).length;
  assert.equal(fetchCountAfterFilter, fetchCountBeforeFilter);
  assert.equal(getIndex().viewModel.scope.hasActiveClientFilters, true);
  assert.equal(getIndex().viewModel.scope.matchedCount, 1);
  assert.equal(getIndex().viewModel.scope.pageCount, 2);
  assert.equal(getIndex().viewModel.scope.totalCount, 12);

  // 搜索不存在关键字 -> 三级空态 empty-filter
  react.act(() => {
    getIndex().callbacks.onSearchQueryChange('non-existent-needle');
  });
  assert.equal(getIndex().viewModel.diagnostic.kind, 'empty-filter');
  assert.equal(getIndex().viewModel.scope.matchedCount, 0);

  // 一键切至 100 条/页 & 重置筛选
  react.act(() => {
    getIndex().callbacks.onSwitchToPageSize100();
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.pagination.pageSize, 100);
  assert.equal(getIndex().viewModel.pagination.page, 1);

  react.act(() => {
    getIndex().callbacks.onResetFilters();
  });
  assert.equal(getIndex().viewModel.diagnostic.kind, 'ready');
  assert.equal(getIndex().viewModel.rows.length, 12);

  // 6. 当前作用域无运行 -> empty-scope，并可一键清除范围
  react.act(() => {
    dom.window.history.pushState(
      null,
      '',
      '/?projectKind=explicit&project=NonExistent',
    );
    dom.window.dispatchEvent(new dom.PopStateEvent('popstate'));
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.diagnostic.kind, 'empty-scope');
  react.act(() => {
    getIndex().callbacks.onClearScope();
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.diagnostic.kind, 'ready');

  // 7. 无范围越界 ?page=99 -> empty-page（区别于 empty-scope），并可一键回到第 1 页
  react.act(() => {
    dom.window.history.pushState(null, '', '/?page=99');
    dom.window.dispatchEvent(new dom.PopStateEvent('popstate'));
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  const outOfRangeDiag = getIndex().viewModel.diagnostic;
  assert.equal(outOfRangeDiag.kind, 'empty-page');
  if (outOfRangeDiag.kind === 'empty-page') {
    assert.equal(outOfRangeDiag.page, 99);
    assert.equal(outOfRangeDiag.totalPages, 1);
    assert.equal(outOfRangeDiag.total, 12);
    assert.equal(outOfRangeDiag.resetPageHref, '/');
  }
  react.act(() => {
    getIndex().callbacks.onResetToFirstPage();
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.diagnostic.kind, 'ready');
  assert.equal(getIndex().viewModel.pagination.page, 1);
});

interface RunDetailModule {
  useRunDetail: (options: {
    runId: string;
    selectedAttemptId: string | null;
  }) => {
    viewModel: {
      diagnostic:
        | { kind: 'loading' }
        | { kind: 'ready' }
        | { kind: 'not-found'; runId: string; message: string }
        | { kind: 'history-unavailable'; message: string }
        | { kind: 'error'; code: string; message: string };
      refreshing: boolean;
      runId: string;
      selectedAttemptId: string | null;
      defaultAttemptId: string | null;
      detail: { id: string; status: string } | null;
      sameRoundGates: Array<{ key: string; round: number; status: string }>;
      stageAttempts: Array<{ attemptId: string; status: string }>;
      header: {
        runId: string;
        workflow: string;
        status: string;
        acceptance: string;
        displayTitle: string;
        elapsedLabel: string;
      } | null;
      matrix: {
        columns: Array<{ key: string; label: string }>;
        rows: Array<{
          round: number;
          cells: Record<
            string,
            {
              stageKey: string;
              status: string;
              selected: boolean;
              latestAttemptId: string | null;
              href: string | null;
            }
          >;
        }>;
        collapsed: boolean;
      } | null;
      sidebar: {
        open: boolean;
        q: string;
        backToIndexHref: string;
        items: Array<{
          runId: string;
          pinned: boolean;
          pinnedLabel: string | null;
          active: boolean;
          workflow: string;
          title: string;
          stageProgressText: string;
          href: string;
        }>;
        pagination: {
          page: number;
          totalPages: number;
        };
      };
    };
    callbacks: {
      onSelectAttempt: (attemptId: string) => void;
      onSelectDefaultAttempt: () => void;
      onToggleMatrixCollapsed: () => void;
      onToggleSidebar: () => void;
      onCloseSidebar: () => void;
      onSidebarSearchChange: (q: string) => void;
      onSidebarPageChange: (page: number) => void;
      onRefresh: () => void;
    };
  };
}

await test('L4 run-detail：自适应轮询（终结态停止）、默认聚焦 replaceState 与点击矩阵 pushState、侧栏置顶当前查看项与 AbortController 中止', async (t) => {
  const { state, runDetail } = await loadCombinedWebModules<{
    state: StateModule & {
      usePollingControl: () => {
        status: 'live' | 'idle' | 'paused';
        activeIntervalMs: number | null;
        triggerRefresh: () => void;
      };
    };
    runDetail: RunDetailModule;
  }>({
    state: 'apps/web/src/state/index.ts',
    runDetail: 'apps/web/src/features/run-detail/index.ts',
  });

  const root = mkdtempSync(join(tmpdir(), 'sofa-web-detail-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');

  let builderAttempt1 = '';
  let reviewerStage1: ReturnType<typeof history.beginStage> | null = null;
  let reviewerAttempt1 = '';
  const history = openHistory(dbPath);
  try {
    // 写入 12 条已完成运行，确保第 1 页（pageSize=10）不包含最早的 run-01
    for (let i = 1; i <= 12; i += 1) {
      const id = `run-${String(i).padStart(2, '0')}`;
      const execId = `exec-${i}`;
      history.start({
        runId: id,
        executionId: execId,
        checkout: '/repo/alpha',
        project: 'Alpha',
        workflow: 'build',
        request: { version: 2, text: `Detail task ${i}` },
        config: {},
        specification: null,
      });
      if (i === 1) {
        const b = history.beginStage(id, execId, 'builder', 1);
        builderAttempt1 = b.attemptId;
        history.finishStage(b, {
          status: 'completed',
          result: {
            role: 'builder',
            summary: 'built',
            commitMessage: 'feat: x',
            scopeExtensions: [],
            remainingIssues: [],
          },
        });
        const q = history.beginStage(id, execId, 'quality', 1);
        history.finishStage(q, {
          status: 'completed',
          result: {
            passed: true,
            checks: [],
          },
        });
        const rev = history.beginStage(id, execId, 'reviewer', 1);
        reviewerStage1 = rev;
        reviewerAttempt1 = rev.attemptId;
        // 保持 reviewer running，使 run-01 处于运行中
      } else {
        const s = history.beginStage(id, execId, 'scout', 1);
        history.finishStage(s, {
          status: 'completed',
          result: {
            role: 'scout',
            summary: 'done',
            findings: [],
          },
        });
        history.finish({
          runId: id,
          executionId: execId,
          status: 'completed',
          result: null,
          error: null,
          cleanupErrors: [],
        });
      }
    }
  } finally {
    history.close();
  }

  const baseUrl = await startTestServer(t, dbPath);
  const { requestedPaths } = withBaseFetch(t, baseUrl);
  const { dom, mount } = withHappyDom(
    t,
    `${baseUrl}/runs/run-01?projectKind=explicit&project=Alpha&pageSize=10`,
  );

  const historyLenBeforeAutoFocus = dom.window.history.length;
  const setRunIdExternally: { current: ((id: string) => void) | null } = {
    current: null,
  };
  const latestDetail: {
    current: ReturnType<RunDetailModule['useRunDetail']> | null;
  } = { current: null };
  const latestPolling: {
    current: {
      status: 'live' | 'idle' | 'paused';
      activeIntervalMs: number | null;
      triggerRefresh: () => void;
    } | null;
  } = { current: null };

  function Probe() {
    const [runId, setRunId] = react.useState('run-01');
    setRunIdExternally.current = setRunId;
    const pathname = dom.window.location.pathname;
    const match = /^\/runs\/[^/]+\/attempts\/([^/]+)$/.exec(pathname);
    const selectedAttemptId = match?.[1] ? decodeURIComponent(match[1]) : null;
    latestDetail.current = runDetail.useRunDetail({ runId, selectedAttemptId });
    latestPolling.current = state.usePollingControl();
    return react.createElement('div', null, 'detail-probe');
  }

  mount(
    react.createElement(
      state.PollingProvider,
      null,
      react.createElement(
        state.ProjectsProvider,
        null,
        react.createElement(
          state.RunCatalogProvider,
          null,
          react.createElement(Probe),
        ),
      ),
    ),
  );

  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 100));
  });

  // 1. 直接访问 /runs/run-01：自动聚焦首个 running 尝试 (reviewerAttempt1)，且不增加 history 栈长度并保留查询参数
  assert.equal(latestDetail.current?.viewModel.diagnostic.kind, 'ready');
  assert.equal(
    dom.window.location.pathname,
    `/runs/run-01/attempts/${reviewerAttempt1}`,
  );
  assert.equal(
    dom.window.location.search,
    '?projectKind=explicit&project=Alpha&pageSize=10',
  );
  assert.equal(dom.window.history.length, historyLenBeforeAutoFocus);

  // 2. 运行中详情以 1500ms 高频轮询
  assert.equal(latestPolling.current?.activeIntervalMs, 1500);
  assert.equal(latestDetail.current?.viewModel.header?.status, 'running');
  assert.ok(latestDetail.current?.viewModel.matrix);
  assert.equal(
    latestDetail.current?.viewModel.matrix.rows[0]?.cells.reviewer?.selected,
    true,
  );
  assert.ok(
    latestDetail.current?.viewModel.sameRoundGates.some(
      (g) => g.key === 'quality',
    ),
  );
  assert.equal(latestDetail.current?.viewModel.stageAttempts.length, 1);

  // 3. 直链 run-01 不在 page=1 (pageSize=10 仅包含 run-12..run-03) 内时，左侧目录顶部置顶「当前查看」高亮项
  const pinnedItem = latestDetail.current?.viewModel.sidebar.items[0];
  assert.ok(pinnedItem);
  assert.equal(pinnedItem.runId, 'run-01');
  assert.equal(pinnedItem.pinned, true);
  assert.equal(pinnedItem.pinnedLabel, '当前查看');
  assert.equal(pinnedItem.active, true);
  assert.equal(pinnedItem.stageProgressText, '2/3 阶段');

  // 4. 点击矩阵单元格切换尝试：通过 pushState 写入历史栈并保留查询参数
  const lenBeforeClick = dom.window.history.length;
  react.act(() => {
    latestDetail.current!.callbacks.onSelectAttempt(builderAttempt1);
  });
  assert.equal(
    dom.window.location.pathname,
    `/runs/run-01/attempts/${builderAttempt1}`,
  );
  assert.equal(
    dom.window.location.search,
    '?projectKind=explicit&project=Alpha&pageSize=10',
  );
  assert.equal(dom.window.history.length, lenBeforeClick + 1);

  // 5. 矩阵折叠态 & 窄屏侧栏抽屉态 & 侧栏搜索不触发 /api/runs 重拉
  assert.equal(latestDetail.current?.viewModel.matrix?.collapsed, false);
  react.act(() => {
    latestDetail.current!.callbacks.onToggleMatrixCollapsed();
    latestDetail.current!.callbacks.onToggleSidebar();
  });
  assert.equal(latestDetail.current?.viewModel.matrix?.collapsed, true);
  assert.equal(latestDetail.current?.viewModel.sidebar.open, true);

  const catalogFetchesBeforeSearch = requestedPaths.filter((p) =>
    p.startsWith('/api/runs?'),
  ).length;
  react.act(() => {
    latestDetail.current!.callbacks.onSidebarSearchChange('Detail task 10');
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  const catalogFetchesAfterSearch = requestedPaths.filter((p) =>
    p.startsWith('/api/runs?'),
  ).length;
  assert.equal(catalogFetchesAfterSearch, catalogFetchesBeforeSearch);

  // 6. run-01 完成后，RunDetail 停止高频轮询（由于目录页 run-12..run-03 均为 completed，总活跃间隔降为目录的 10000ms）
  const historyFinish = openHistory(dbPath);
  try {
    assert.ok(reviewerStage1);
    historyFinish.finishStage(reviewerStage1, {
      status: 'completed',
      result: {
        role: 'reviewer',
        summary: 'ok',
        approved: true,
        standards: { report: 'ok', summary: 'ok', findings: [] },
        spec: { report: 'ok', summary: 'ok', findings: [] },
      },
    });
    historyFinish.finish({
      runId: 'run-01',
      executionId: 'exec-1',
      status: 'completed',
      result: null,
      error: null,
      cleanupErrors: [],
    });
  } finally {
    historyFinish.close();
  }
  react.act(() => {
    latestDetail.current!.callbacks.onRefresh();
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(latestDetail.current?.viewModel.header?.status, 'completed');
  // RunDetail 自身停止轮询（false），故全局最小轮询间隔回落至 Catalog/Projects 的 10000ms
  assert.equal(latestPolling.current?.activeIntervalMs, 10_000);

  // 7. 切到已存在于当前页的 run-10，置顶项不再重复出现
  react.act(() => {
    latestDetail.current!.callbacks.onSidebarSearchChange('');
    setRunIdExternally.current?.('run-10');
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(
    latestDetail.current?.viewModel.sidebar.items.some((item) => item.pinned),
    false,
  );
  assert.equal(
    latestDetail.current?.viewModel.sidebar.items.find(
      (item) => item.runId === 'run-10',
    )?.active,
    true,
  );

  // 8. runId 切换与组件卸载时通过 AbortController 立即中止在途请求
  const observedDetailSignals: AbortSignal[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const reqUrl =
      typeof input === 'string'
        ? new URL(input, baseUrl)
        : input instanceof URL
          ? input
          : new URL(input.url, baseUrl);
    if (reqUrl.pathname === '/api/runs/run-slow') {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          observedDetailSignals.push(signal);
          signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }
      });
    }
    return originalFetch(reqUrl, init);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  react.act(() => {
    setRunIdExternally.current?.('run-slow');
  });
  assert.equal(observedDetailSignals.length, 1);
  assert.equal(observedDetailSignals[0]?.aborted, false);

  react.act(() => {
    setRunIdExternally.current?.('run-09');
  });
  assert.equal(observedDetailSignals[0]?.aborted, true);

  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

  // 9. 404 run_not_found 诊断状态且停止轮询
  react.act(() => {
    setRunIdExternally.current?.('missing-run-id');
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(latestDetail.current?.viewModel.diagnostic.kind, 'not-found');

  // 10. 组件卸载时中止在途请求
  react.act(() => {
    setRunIdExternally.current?.('run-slow');
  });
  assert.equal(observedDetailSignals.length, 2);
  assert.equal(observedDetailSignals[1]?.aborted, false);
});

await test('L4 run-detail：独立挂载卸载时通过 AbortController 中止在途请求', async (t) => {
  const { state, runDetail } = await loadCombinedWebModules<{
    state: StateModule;
    runDetail: RunDetailModule;
  }>({
    state: 'apps/web/src/state/index.ts',
    runDetail: 'apps/web/src/features/run-detail/index.ts',
  });

  const root = mkdtempSync(join(tmpdir(), 'sofa-web-unmount-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');
  const emptyHistory = openHistory(dbPath);
  emptyHistory.close();
  const baseUrl = await startTestServer(t, dbPath);

  const abortedSignals: AbortSignal[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const reqUrl =
      typeof input === 'string'
        ? new URL(input, baseUrl)
        : input instanceof URL
          ? input
          : new URL(input.url, baseUrl);
    if (reqUrl.pathname === '/api/runs/run-hang') {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          abortedSignals.push(signal);
          signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }
      });
    }
    return originalFetch(reqUrl, init);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const { dom } = withHappyDom(t, `${baseUrl}/runs/run-hang`);
  const container = dom.document.createElement('div');
  dom.document.body.appendChild(container);
  const reactRoot = reactDomClient.createRoot(container);

  function Probe() {
    runDetail.useRunDetail({ runId: 'run-hang', selectedAttemptId: null });
    return react.createElement('div', null, 'hang');
  }

  react.act(() => {
    reactRoot.render(
      react.createElement(
        state.PollingProvider,
        null,
        react.createElement(
          state.ProjectsProvider,
          null,
          react.createElement(
            state.RunCatalogProvider,
            null,
            react.createElement(Probe),
          ),
        ),
      ),
    );
  });

  assert.equal(abortedSignals.length, 1);
  assert.equal(abortedSignals[0]?.aborted, false);

  react.act(() => {
    reactRoot.unmount();
  });
  assert.equal(abortedSignals[0]?.aborted, true);
});
