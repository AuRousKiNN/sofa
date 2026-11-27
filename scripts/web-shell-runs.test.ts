import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type * as React from 'react';
import { openHistory } from '../dist/modules/history/index.js';
import { serveHistory } from '../dist/modules/web/index.js';
import {
  isRecord,
  loadBundledModule,
  loadCommonJsModule,
  mountReactDom,
} from './fixtures/web-test-harness.ts';
import type { MountedReactDom } from './fixtures/web-test-harness.ts';

interface ReactWithHooks {
  readonly useState: typeof React.useState;
}

function isReactWithHooks(value: unknown): value is ReactWithHooks {
  return isRecord(value) && typeof value.useState === 'function';
}

function getReactUseState(dom: MountedReactDom): typeof React.useState {
  const reactModule: unknown = dom.externals.get('react');
  if (!isReactWithHooks(reactModule)) {
    assert.fail('react 运行时缺少 useState 导出');
  }
  return reactModule.useState;
}

function buildTestExternals(dom: MountedReactDom): Map<string, unknown> {
  const externals = new Map<string, unknown>(dom.externals);
  externals.set('zod', loadCommonJsModule('zod'));
  return externals;
}

async function loadCombinedWebModules<T>(options: {
  readonly t: TestContext;
  readonly entries: Readonly<Record<string, string>>;
  readonly externals: ReadonlyMap<string, unknown>;
  readonly guard: (exports: unknown) => exports is T;
  readonly errorMessage: string;
}): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'sofa-web-entry-'));
  options.t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entryPath = join(dir, 'entry.ts');
  const contents = Object.entries(options.entries)
    .map(
      ([key, filePath]) =>
        `export * as ${key} from ${JSON.stringify(resolve(filePath))};`,
    )
    .join('\n');
  writeFileSync(entryPath, contents, 'utf8');
  return loadBundledModule({
    entryPoint: entryPath,
    externals: options.externals,
    guard: options.guard,
    errorMessage: options.errorMessage,
  });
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

interface StateModule {
  readonly PollingProvider: React.ComponentType<{ children?: React.ReactNode }>;
  readonly ProjectsProvider: React.ComponentType<{
    children?: React.ReactNode;
  }>;
  readonly RunCatalogProvider: React.ComponentType<{
    children?: React.ReactNode;
  }>;
}

interface StateWithPollingControlModule extends StateModule {
  readonly usePollingControl: () => {
    readonly status: 'live' | 'idle' | 'paused';
    readonly activeIntervalMs: number | null;
    readonly triggerRefresh: () => void;
  };
}

interface ShellModule {
  readonly useShellNavigation: () => {
    readonly header: {
      readonly homeHref: string;
      readonly allProjectsHref: string;
      readonly allProjectsSelected: boolean;
      readonly selectedProject: {
        readonly kind: 'explicit' | 'checkout';
        readonly id: string;
      } | null;
      readonly selectedProjectLabel: string;
      readonly projectSearch: string;
      readonly projectGroups: Array<{
        readonly kind: 'explicit' | 'checkout';
        readonly label: string;
        readonly options: Array<{
          readonly key: string;
          readonly kind: 'explicit' | 'checkout';
          readonly id: string;
          readonly label: string;
          readonly typeLabel: string;
          readonly runCount: number;
          readonly selected: boolean;
          readonly href: string;
        }>;
      }>;
      readonly checkoutFilter: {
        readonly projectId: string;
        readonly selectedCheckout: string | null;
        readonly allHref: string;
        readonly options: Array<{
          readonly checkout: string;
          readonly label: string;
          readonly fullPath: string;
          readonly runCount: number;
          readonly selected: boolean;
          readonly href: string;
        }>;
      } | null;
      readonly crossProjectCheckout: {
        readonly title: string;
        readonly checkout: string;
        readonly displayPath: string;
        readonly clearHref: string;
      } | null;
      readonly polling: {
        readonly status: 'live' | 'idle' | 'paused';
        readonly activeIntervalMs: number | null;
        readonly lastUpdatedAt: number | null;
        readonly paused: boolean;
        readonly hidden: boolean;
      };
    };
    readonly callbacks: {
      readonly onProjectSearchChange: (search: string) => void;
      readonly onSelectProject: (
        project: {
          readonly kind: 'explicit' | 'checkout';
          readonly id: string;
        } | null,
      ) => void;
      readonly onSelectCheckout: (checkout: string | null) => void;
      readonly onClearCheckoutHistory: () => void;
      readonly onRefresh: () => void;
      readonly onTogglePaused: () => void;
    };
  };
}

interface RunIndexModule {
  readonly useRunIndex: () => {
    readonly viewModel: {
      readonly diagnostic:
        | { readonly kind: 'ready' }
        | { readonly kind: 'loading' }
        | {
            readonly kind: 'invalid-query';
            readonly issues: string[];
            readonly resetHref: string;
          }
        | { readonly kind: 'history-unavailable'; readonly message: string }
        | {
            readonly kind: 'error';
            readonly code: string;
            readonly message: string;
            readonly isBadRequest: boolean;
            readonly resetHref: string;
          }
        | { readonly kind: 'empty-db' }
        | { readonly kind: 'empty-scope'; readonly clearScopeHref: string }
        | {
            readonly kind: 'empty-page';
            readonly page: number;
            readonly totalPages: number;
            readonly total: number;
            readonly resetPageHref: string;
          }
        | { readonly kind: 'empty-filter' };
      readonly refreshing: boolean;
      readonly rows: Array<{
        readonly id: string;
        readonly shortId: string;
        readonly href: string;
        readonly workflow: string;
        readonly status: string;
        readonly acceptance: string;
        readonly displayTitle: string;
        readonly error: string | null;
        readonly elapsedLabel: string;
        readonly totalTokensLabel: string;
      }>;
      readonly pagination: {
        readonly page: number;
        readonly pageSize: 10 | 25 | 50 | 100;
        readonly pageSizeOptions: readonly (10 | 25 | 50 | 100)[];
        readonly total: number;
        readonly totalPages: number;
        readonly canPrevPage: boolean;
        readonly canNextPage: boolean;
      };
      readonly filters: {
        readonly status: 'running' | 'completed' | 'interrupted' | null;
        readonly acceptance: 'unknown' | 'passed' | 'failed' | null;
        readonly workflow: string | null;
        readonly q: string;
        readonly workflowOptions: string[];
      };
      readonly scope: {
        readonly matchedCount: number;
        readonly pageCount: number;
        readonly totalCount: number;
        readonly hasActiveClientFilters: boolean;
        readonly hasActiveServerScope: boolean;
        readonly summaryText: string;
      };
    };
    readonly callbacks: {
      readonly onPageChange: (page: number) => void;
      readonly onPageSizeChange: (pageSize: 10 | 25 | 50 | 100) => void;
      readonly onSwitchToPageSize100: () => void;
      readonly onStatusFilterChange: (
        status: 'running' | 'completed' | 'interrupted' | null,
      ) => void;
      readonly onAcceptanceFilterChange: (
        acceptance: 'unknown' | 'passed' | 'failed' | null,
      ) => void;
      readonly onWorkflowFilterChange: (workflow: string | null) => void;
      readonly onSearchQueryChange: (q: string) => void;
      readonly onResetFilters: () => void;
      readonly onClearScope: () => void;
      readonly onResetToFirstPage: () => void;
      readonly onResetInvalidQuery: () => void;
      readonly onRefresh: () => void;
    };
  };
}

interface RunDetailModule {
  readonly useRunDetail: (options: {
    readonly runId: string;
    readonly selectedAttemptId: string | null;
    readonly mobileSidebar?:
      | {
          readonly open: boolean;
          readonly onClose: () => void;
        }
      | undefined;
  }) => {
    readonly viewModel: {
      readonly diagnostic:
        | { readonly kind: 'loading' }
        | { readonly kind: 'ready' }
        | {
            readonly kind: 'not-found';
            readonly runId: string;
            readonly message: string;
          }
        | { readonly kind: 'history-unavailable'; readonly message: string }
        | {
            readonly kind: 'error';
            readonly code: string;
            readonly message: string;
          };
      readonly invalidQuery: {
        readonly issues: string[];
        readonly resetHref: string;
      } | null;
      readonly refreshing: boolean;
      readonly runId: string;
      readonly selectedAttemptId: string | null;
      readonly defaultAttemptId: string | null;
      readonly detail: { readonly id: string; readonly status: string } | null;
      readonly header: {
        readonly runId: string;
        readonly workflow: string;
        readonly status: string;
        readonly acceptance: string;
        readonly displayTitle: string;
        readonly elapsedLabel: string;
      } | null;
      readonly matrix: {
        readonly columns: Array<{
          readonly key: string;
          readonly label: string;
        }>;
        readonly rows: Array<{
          readonly round: number;
          readonly cells: Record<
            string,
            {
              readonly stageKey: string;
              readonly status: string;
              readonly selected: boolean;
              readonly latestAttemptId: string | null;
              readonly href: string | null;
            }
          >;
        }>;
        readonly collapsed: boolean;
      } | null;
      readonly sidebar: {
        readonly desktopOpen: boolean;
        readonly mobileOpen: boolean;
        readonly q: string;
        readonly backToIndexHref: string;
        readonly items: Array<{
          readonly runId: string;
          readonly pinned: boolean;
          readonly pinnedLabel: string | null;
          readonly active: boolean;
          readonly workflow: string;
          readonly title: string;
          readonly stageProgressText: string;
          readonly href: string;
        }>;
        readonly pagination: {
          readonly page: number;
          readonly totalPages: number;
        };
      };
    };
    readonly callbacks: {
      readonly onSelectAttempt: (attemptId: string) => void;
      readonly onSelectDefaultAttempt: () => void;
      readonly onToggleMatrixCollapsed: () => void;
      readonly onToggleDesktopSidebar: () => void;
      readonly onCloseMobileSidebar: () => void;
      readonly onSidebarSearchChange: (q: string) => void;
      readonly onSidebarPageChange: (page: number) => void;
      readonly onResetInvalidQuery: () => void;
      readonly onRefresh: () => void;
    };
  };
}

interface AppModule {
  readonly App: React.FC;
}

function isStateModule(value: unknown): value is StateModule {
  return (
    isRecord(value) &&
    typeof value.PollingProvider === 'function' &&
    typeof value.ProjectsProvider === 'function' &&
    typeof value.RunCatalogProvider === 'function'
  );
}

function isStateWithPollingControlModule(
  value: unknown,
): value is StateWithPollingControlModule {
  return (
    isRecord(value) &&
    typeof value.usePollingControl === 'function' &&
    isStateModule(value)
  );
}

function isShellModule(value: unknown): value is ShellModule {
  return isRecord(value) && typeof value.useShellNavigation === 'function';
}

function isRunIndexModule(value: unknown): value is RunIndexModule {
  return isRecord(value) && typeof value.useRunIndex === 'function';
}

function isRunDetailModule(value: unknown): value is RunDetailModule {
  return isRecord(value) && typeof value.useRunDetail === 'function';
}

function isAppModule(value: unknown): value is AppModule {
  return isRecord(value) && typeof value.App === 'function';
}

function isCombinedShellModules(
  value: unknown,
): value is { readonly state: StateModule; readonly shell: ShellModule } {
  return (
    isRecord(value) && isStateModule(value.state) && isShellModule(value.shell)
  );
}

function isCombinedRunIndexModules(value: unknown): value is {
  readonly state: StateWithPollingControlModule;
  readonly runIndex: RunIndexModule;
} {
  return (
    isRecord(value) &&
    isStateWithPollingControlModule(value.state) &&
    isRunIndexModule(value.runIndex)
  );
}

function isCombinedRunDetailModules(value: unknown): value is {
  readonly state: StateWithPollingControlModule;
  readonly runDetail: RunDetailModule;
} {
  return (
    isRecord(value) &&
    isStateWithPollingControlModule(value.state) &&
    isRunDetailModule(value.runDetail)
  );
}

await test('L4 shell：项目分组、大小写与末尾空格保留、多工作区子筛选、?checkout= 跨项目横幅与切换重置规则', async (t) => {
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
  const dom = mountReactDom(t, {
    url: `${baseUrl}/?checkout=${encodeURIComponent('/removed/shop ')}&page=3&pageSize=50`,
  });
  const { state, shell } = await loadCombinedWebModules({
    t,
    entries: {
      state: 'apps/web/src/state/index.ts',
      shell: 'apps/web/src/features/shell/index.ts',
    },
    externals: buildTestExternals(dom),
    guard: isCombinedShellModules,
    errorMessage: 'shell 组合模块导出不符合预期',
  });

  const latestShell: {
    current: ReturnType<ShellModule['useShellNavigation']> | null;
  } = { current: null };
  function Probe() {
    latestShell.current = shell.useShellNavigation();
    return dom.createElement('div', null, 'shell-probe');
  }

  dom.render(
    dom.createElement(
      state.PollingProvider,
      null,
      dom.createElement(
        state.ProjectsProvider,
        null,
        dom.createElement(
          state.RunCatalogProvider,
          null,
          dom.createElement(Probe),
        ),
      ),
    ),
  );

  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

  const getShell = () => {
    assert.ok(latestShell.current);
    return latestShell.current;
  };

  // 1. 识别仅带 ?checkout= 的跨项目路径历史横幅并保留末尾空格
  assert.ok(getShell().header.crossProjectCheckout);
  assert.equal(
    getShell().header.crossProjectCheckout?.title,
    '路径历史（跨项目）',
  );
  assert.equal(
    getShell().header.crossProjectCheckout?.checkout,
    '/removed/shop ',
  );
  assert.equal(getShell().header.allProjectsSelected, false);

  // 2. 项目分组（explicit / checkout）、类型标签、计数与大小写/末尾空格保留
  const explicitGroup = getShell().header.projectGroups.find(
    (g) => g.kind === 'explicit',
  );
  const checkoutGroup = getShell().header.projectGroups.find(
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
  dom.act(() => {
    getShell().callbacks.onProjectSearchChange('/removed/shop ');
  });
  assert.equal(getShell().header.projectGroups.length, 1);
  assert.equal(
    getShell().header.projectGroups[0]?.options[0]?.id,
    '/removed/shop ',
  );
  dom.act(() => {
    getShell().callbacks.onProjectSearchChange('');
  });

  // 4. 清除跨项目路径历史回到全部项目，清空 checkout 且重置 page=1（保留 pageSize=50）
  dom.act(() => {
    getShell().callbacks.onClearCheckoutHistory();
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  assert.equal(getShell().header.crossProjectCheckout, null);
  assert.equal(getShell().header.allProjectsSelected, true);
  assert.equal(dom.window.location.search, '?pageSize=50');

  // 5. 选中含 >=2 工作区的显式项目 Shop，派生工作区子筛选（中间截断 label + 完整 fullPath）
  dom.act(() => {
    getShell().callbacks.onSelectProject({
      kind: 'explicit',
      id: 'Shop',
    });
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  assert.equal(
    dom.window.location.search,
    '?projectKind=explicit&project=Shop&pageSize=50',
  );
  const checkoutFilter = getShell().header.checkoutFilter;
  assert.ok(checkoutFilter);
  assert.equal(checkoutFilter.selectedCheckout, null);
  assert.equal(checkoutFilter.options.length, 2);
  const firstCheckout = checkoutFilter.options[0];
  assert.ok(firstCheckout);
  assert.equal(firstCheckout.fullPath, longWorktreeA);
  assert.ok(firstCheckout.label.includes('…'));

  // 选中单一工作区，再切换回单工作区项目 shop：应清空 checkout、重置 page=1 保留 pageSize=50，且 checkoutFilter 为 null
  dom.act(() => {
    getShell().callbacks.onSelectCheckout(longWorktreeA);
  });
  assert.ok(
    new URLSearchParams(dom.window.location.search).get('checkout') ===
      longWorktreeA,
  );

  dom.act(() => {
    getShell().callbacks.onSelectProject({
      kind: 'explicit',
      id: 'shop',
    });
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  assert.equal(
    dom.window.location.search,
    '?projectKind=explicit&project=shop&pageSize=50',
  );
  assert.equal(getShell().header.checkoutFilter, null);

  // 6. 顶栏轮询胶囊状态与暂停/恢复控制
  assert.equal(getShell().header.polling.paused, false);
  assert.ok(getShell().header.polling.lastUpdatedAt !== null);
  dom.act(() => {
    getShell().callbacks.onTogglePaused();
  });
  assert.equal(getShell().header.polling.paused, true);
  assert.equal(getShell().header.polling.status, 'paused');
  dom.act(() => {
    getShell().callbacks.onTogglePaused();
  });
  assert.equal(getShell().header.polling.paused, false);
});

await test('L4 run-index：服务端分页与客户端筛选不重拉、作用范围计数、503/400/三级空态与自适应轮询', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-index-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');

  const baseUrl = await startTestServer(t, dbPath);
  const { requestedPaths } = withBaseFetch(t, baseUrl);
  const dom = mountReactDom(t, { url: `${baseUrl}/?page=0` });
  const { state, runIndex } = await loadCombinedWebModules({
    t,
    entries: {
      state: 'apps/web/src/state/index.ts',
      runIndex: 'apps/web/src/features/run-index/index.ts',
    },
    externals: buildTestExternals(dom),
    guard: isCombinedRunIndexModules,
    errorMessage: 'run-index 组合模块导出不符合预期',
  });

  const latestIndex: {
    current: ReturnType<RunIndexModule['useRunIndex']> | null;
  } = { current: null };
  const latestPolling: {
    current: ReturnType<
      StateWithPollingControlModule['usePollingControl']
    > | null;
  } = { current: null };

  function Probe() {
    latestIndex.current = runIndex.useRunIndex();
    latestPolling.current = state.usePollingControl();
    return dom.createElement('div', null, 'index-probe');
  }

  dom.render(
    dom.createElement(
      state.PollingProvider,
      null,
      dom.createElement(
        state.ProjectsProvider,
        null,
        dom.createElement(
          state.RunCatalogProvider,
          null,
          dom.createElement(Probe),
        ),
      ),
    ),
  );

  await dom.act(async () => {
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
  dom.act(() => {
    getIndex().callbacks.onResetInvalidQuery();
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(dom.window.location.search, '');
  assert.equal(getIndex().viewModel.diagnostic.kind, 'history-unavailable');

  // 2. 创建空数据库 -> empty-db
  const emptyHistory = openHistory(dbPath);
  emptyHistory.close();
  dom.act(() => {
    getIndex().callbacks.onRefresh();
  });
  await dom.act(async () => {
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

  dom.act(() => {
    getIndex().callbacks.onRefresh();
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

  // 默认 pageSize=25，当前页含 running，轮询应为 1500ms
  assert.equal(getIndex().viewModel.diagnostic.kind, 'ready');
  assert.equal(getIndex().viewModel.pagination.pageSize, 25);
  assert.deepEqual(
    getIndex().viewModel.pagination.pageSizeOptions,
    [10, 25, 50, 100],
  );
  assert.equal(getIndex().viewModel.pagination.total, 12);
  assert.equal(getPolling().activeIntervalMs, 1500);

  // 4. 切换 pageSize=10（第 1 页含 run-12 running，第 2 页不含 running -> 10000ms）
  dom.act(() => {
    getIndex().callbacks.onPageSizeChange(10);
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.pagination.pageSize, 10);
  assert.equal(getIndex().viewModel.pagination.totalPages, 2);
  assert.equal(getIndex().viewModel.rows.length, 10);
  assert.equal(getPolling().activeIntervalMs, 1500);

  dom.act(() => {
    getIndex().callbacks.onPageChange(2);
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.pagination.page, 2);
  assert.equal(getIndex().viewModel.rows.length, 2);
  assert.equal(getPolling().activeIntervalMs, 10_000);

  // 5. 客户端快捷筛选不透传后端、不触发 /api/runs 重拉，且计数准确
  const fetchCountBeforeFilter = requestedPaths.filter((p) =>
    p.startsWith('/api/runs'),
  ).length;
  dom.act(() => {
    getIndex().callbacks.onWorkflowFilterChange('build');
  });
  await dom.act(async () => {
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
  dom.act(() => {
    getIndex().callbacks.onSearchQueryChange('non-existent-needle');
  });
  assert.equal(getIndex().viewModel.diagnostic.kind, 'empty-filter');
  assert.equal(getIndex().viewModel.scope.matchedCount, 0);

  // 一键切至 100 条/页 & 重置筛选
  dom.act(() => {
    getIndex().callbacks.onSwitchToPageSize100();
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.pagination.pageSize, 100);
  assert.equal(getIndex().viewModel.pagination.page, 1);

  dom.act(() => {
    getIndex().callbacks.onResetFilters();
  });
  assert.equal(getIndex().viewModel.diagnostic.kind, 'ready');
  assert.equal(getIndex().viewModel.rows.length, 12);

  // 6. 当前作用域无运行 -> empty-scope，并可一键清除范围
  dom.act(() => {
    dom.window.history.pushState(
      null,
      '',
      '/?projectKind=explicit&project=NonExistent',
    );
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.diagnostic.kind, 'empty-scope');
  dom.act(() => {
    getIndex().callbacks.onClearScope();
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.diagnostic.kind, 'ready');

  // 7. 无范围越界 ?page=99 -> empty-page（区别于 empty-scope），并可一键回到第 1 页
  dom.act(() => {
    dom.window.history.pushState(null, '', '/?page=99');
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  });
  await dom.act(async () => {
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
  dom.act(() => {
    getIndex().callbacks.onResetToFirstPage();
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getIndex().viewModel.diagnostic.kind, 'ready');
  assert.equal(getIndex().viewModel.pagination.page, 1);
});

await test('L4 run-detail：自适应轮询（终结态停止）、默认聚焦 replaceState 与点击矩阵 pushState、侧栏置顶当前查看项与 AbortController 中止', async (t) => {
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
  const dom = mountReactDom(t, {
    url: `${baseUrl}/runs/run-01?projectKind=explicit&project=Alpha&pageSize=10`,
  });
  const useState = getReactUseState(dom);
  const { state, runDetail } = await loadCombinedWebModules({
    t,
    entries: {
      state: 'apps/web/src/state/index.ts',
      runDetail: 'apps/web/src/features/run-detail/index.ts',
    },
    externals: buildTestExternals(dom),
    guard: isCombinedRunDetailModules,
    errorMessage: 'run-detail 组合模块导出不符合预期',
  });

  const historyLenBeforeAutoFocus = dom.window.history.length;
  const setRunIdExternally: { current: ((id: string) => void) | null } = {
    current: null,
  };
  const setMobileOpenExternally: {
    current: ((open: boolean) => void) | null;
  } = { current: null };
  const latestDetail: {
    current: ReturnType<RunDetailModule['useRunDetail']> | null;
  } = { current: null };
  const latestPolling: {
    current: ReturnType<
      StateWithPollingControlModule['usePollingControl']
    > | null;
  } = { current: null };

  function Probe() {
    const [runId, setRunId] = useState('run-01');
    const [mobileOpen, setMobileOpen] = useState(false);
    setRunIdExternally.current = setRunId;
    setMobileOpenExternally.current = setMobileOpen;
    const pathname = dom.window.location.pathname;
    const match = /^\/runs\/[^/]+\/attempts\/([^/]+)$/.exec(pathname);
    const selectedAttemptId = match?.[1] ? decodeURIComponent(match[1]) : null;
    latestDetail.current = runDetail.useRunDetail({
      runId,
      selectedAttemptId,
      mobileSidebar: {
        open: mobileOpen,
        onClose: () => {
          setMobileOpen(false);
        },
      },
    });
    latestPolling.current = state.usePollingControl();
    return dom.createElement('div', null, 'detail-probe');
  }

  dom.render(
    dom.createElement(
      state.PollingProvider,
      null,
      dom.createElement(
        state.ProjectsProvider,
        null,
        dom.createElement(
          state.RunCatalogProvider,
          null,
          dom.createElement(Probe),
        ),
      ),
    ),
  );

  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 100));
  });

  const getDetail = () => {
    assert.ok(latestDetail.current);
    return latestDetail.current;
  };

  // 1. 直接访问 /runs/run-01：自动聚焦首个 running 尝试 (reviewerAttempt1)，且不增加 history 栈长度并保留查询参数
  assert.equal(getDetail().viewModel.diagnostic.kind, 'ready');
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
  assert.equal(getDetail().viewModel.header?.status, 'running');
  assert.ok(getDetail().viewModel.matrix);
  assert.equal(
    getDetail().viewModel.matrix?.rows[0]?.cells.reviewer?.selected,
    true,
  );
  assert.equal(getDetail().viewModel.invalidQuery, null);

  // 3. 直链 run-01 不在 page=1 (pageSize=10 仅包含 run-12..run-03) 内时，左侧目录顶部置顶「当前查看」高亮项
  const pinnedItem = getDetail().viewModel.sidebar.items[0];
  assert.ok(pinnedItem);
  assert.equal(pinnedItem.runId, 'run-01');
  assert.equal(pinnedItem.pinned, true);
  assert.equal(pinnedItem.pinnedLabel, '当前查看');
  assert.equal(pinnedItem.active, true);
  assert.equal(pinnedItem.stageProgressText, '2/3 阶段');

  // 4. 点击矩阵单元格切换尝试：通过 pushState 写入历史栈并保留查询参数
  const lenBeforeClick = dom.window.history.length;
  dom.act(() => {
    getDetail().callbacks.onSelectAttempt(builderAttempt1);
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

  // 5. 矩阵折叠态、桌面目录默认展开与受控窄屏抽屉独立切换 & 侧栏搜索不触发 /api/runs 重拉
  assert.equal(getDetail().viewModel.matrix?.collapsed, false);
  assert.equal(getDetail().viewModel.sidebar.desktopOpen, true);
  assert.equal(getDetail().viewModel.sidebar.mobileOpen, false);
  dom.act(() => {
    getDetail().callbacks.onToggleMatrixCollapsed();
    getDetail().callbacks.onToggleDesktopSidebar();
    setMobileOpenExternally.current?.(true);
  });
  assert.equal(getDetail().viewModel.matrix?.collapsed, true);
  assert.equal(getDetail().viewModel.sidebar.desktopOpen, false);
  assert.equal(getDetail().viewModel.sidebar.mobileOpen, true);
  dom.act(() => {
    getDetail().callbacks.onCloseMobileSidebar();
  });
  assert.equal(getDetail().viewModel.sidebar.mobileOpen, false);
  assert.equal(getDetail().viewModel.sidebar.desktopOpen, false);

  const catalogFetchesBeforeSearch = requestedPaths.filter((p) =>
    p.startsWith('/api/runs?'),
  ).length;
  dom.act(() => {
    getDetail().callbacks.onSidebarSearchChange('Detail task 10');
  });
  await dom.act(async () => {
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
  dom.act(() => {
    getDetail().callbacks.onRefresh();
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getDetail().viewModel.header?.status, 'completed');
  // RunDetail 自身停止轮询（false），故全局最小轮询间隔回落至 Catalog/Projects 的 10000ms
  assert.equal(latestPolling.current?.activeIntervalMs, 10_000);

  // 7. 切到已存在于当前页的 run-10，置顶项不再重复出现
  dom.act(() => {
    getDetail().callbacks.onSidebarSearchChange('');
    setRunIdExternally.current?.('run-10');
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(
    getDetail().viewModel.sidebar.items.some((item) => item.pinned),
    false,
  );
  assert.equal(
    getDetail().viewModel.sidebar.items.find((item) => item.runId === 'run-10')
      ?.active,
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

  dom.act(() => {
    setRunIdExternally.current?.('run-slow');
  });
  assert.equal(observedDetailSignals.length, 1);
  assert.equal(observedDetailSignals[0]?.aborted, false);

  dom.act(() => {
    setRunIdExternally.current?.('run-09');
  });
  assert.equal(observedDetailSignals[0]?.aborted, true);

  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

  // 9. 404 run_not_found 诊断状态且停止轮询
  dom.act(() => {
    setRunIdExternally.current?.('missing-run-id');
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(getDetail().viewModel.diagnostic.kind, 'not-found');

  // 10. 组件卸载时中止在途请求
  dom.act(() => {
    setRunIdExternally.current?.('run-slow');
  });
  assert.equal(observedDetailSignals.length, 2);
  assert.equal(observedDetailSignals[1]?.aborted, false);
});

await test('L4 run-detail：独立挂载卸载时通过 AbortController 中止在途请求', async (t) => {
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

  const dom = mountReactDom(t, { url: `${baseUrl}/runs/run-hang` });
  const { state, runDetail } = await loadCombinedWebModules({
    t,
    entries: {
      state: 'apps/web/src/state/index.ts',
      runDetail: 'apps/web/src/features/run-detail/index.ts',
    },
    externals: buildTestExternals(dom),
    guard: isCombinedRunDetailModules,
    errorMessage: 'run-detail 组合模块导出不符合预期',
  });

  function Probe() {
    runDetail.useRunDetail({ runId: 'run-hang', selectedAttemptId: null });
    return dom.createElement('div', null, 'hang');
  }

  dom.render(
    dom.createElement(
      state.PollingProvider,
      null,
      dom.createElement(
        state.ProjectsProvider,
        null,
        dom.createElement(
          state.RunCatalogProvider,
          null,
          dom.createElement(Probe),
        ),
      ),
    ),
  );

  assert.equal(abortedSignals.length, 1);
  assert.equal(abortedSignals[0]?.aborted, false);

  dom.unmount();
  assert.equal(abortedSignals[0]?.aborted, true);
});

await test('L4 run-detail：尝试直链携带非法查询参数 ?page=0 时向主区暴露错误提示与重置首页入口', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-detail-invalid-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');

  let attemptId = '';
  const history = openHistory(dbPath);
  try {
    history.start({
      runId: 'run-invalid-q',
      executionId: 'exec-iq',
      checkout: '/repo/alpha',
      project: 'Alpha',
      workflow: 'build',
      request: { version: 2, text: 'Invalid query detail' },
      config: {},
      specification: null,
    });
    const stage = history.beginStage('run-invalid-q', 'exec-iq', 'builder', 1);
    attemptId = stage.attemptId;
    history.finishStage(stage, {
      status: 'completed',
      result: {
        role: 'builder',
        summary: 'done',
        commitMessage: 'feat: iq',
        scopeExtensions: [],
        remainingIssues: [],
      },
    });
    history.finish({
      runId: 'run-invalid-q',
      executionId: 'exec-iq',
      status: 'completed',
      result: null,
      error: null,
      cleanupErrors: [],
    });
  } finally {
    history.close();
  }

  const baseUrl = await startTestServer(t, dbPath);
  const { requestedPaths } = withBaseFetch(t, baseUrl);
  const dom = mountReactDom(t, {
    url: `${baseUrl}/runs/run-invalid-q/attempts/${attemptId}?page=0`,
  });
  const { state, runDetail } = await loadCombinedWebModules({
    t,
    entries: {
      state: 'apps/web/src/state/index.ts',
      runDetail: 'apps/web/src/features/run-detail/index.ts',
    },
    externals: buildTestExternals(dom),
    guard: isCombinedRunDetailModules,
    errorMessage: 'run-detail 组合模块导出不符合预期',
  });

  const latestDetail: {
    current: ReturnType<RunDetailModule['useRunDetail']> | null;
  } = { current: null };

  function Probe() {
    latestDetail.current = runDetail.useRunDetail({
      runId: 'run-invalid-q',
      selectedAttemptId: attemptId,
    });
    return dom.createElement('div', null, 'detail-invalid-probe');
  }

  dom.render(
    dom.createElement(
      state.PollingProvider,
      null,
      dom.createElement(
        state.ProjectsProvider,
        null,
        dom.createElement(
          state.RunCatalogProvider,
          null,
          dom.createElement(Probe),
        ),
      ),
    ),
  );

  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

  assert.ok(latestDetail.current);
  assert.equal(latestDetail.current.viewModel.diagnostic.kind, 'ready');
  assert.ok(latestDetail.current.viewModel.invalidQuery);
  assert.equal(latestDetail.current.viewModel.invalidQuery.resetHref, '/');
  assert.ok(
    latestDetail.current.viewModel.invalidQuery.issues.some((issue) =>
      issue.includes('page'),
    ),
  );
  assert.equal(
    requestedPaths.filter((p) => p.startsWith('/api/runs?')).length,
    0,
  );

  dom.act(() => {
    latestDetail.current?.callbacks.onResetInvalidQuery();
  });
  assert.equal(dom.window.location.pathname, '/');
  assert.equal(dom.window.location.search, '');
});

await test('L4 run-detail 回归：直接访问 /runs/:id?page=0（无 attemptId）详情加载后不触发 replace 吞掉错误横幅且不请求 /api/runs', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-detail-invalid-no-att-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');

  const history = openHistory(dbPath);
  try {
    history.start({
      runId: 'run-invalid-root',
      executionId: 'exec-ir',
      checkout: '/repo/alpha',
      project: 'Alpha',
      workflow: 'build',
      request: { version: 2, text: 'Invalid root detail query' },
      config: {},
      specification: null,
    });
    const stage = history.beginStage(
      'run-invalid-root',
      'exec-ir',
      'builder',
      1,
    );
    history.finishStage(stage, {
      status: 'completed',
      result: {
        role: 'builder',
        summary: 'done',
        commitMessage: 'feat: ir',
        scopeExtensions: [],
        remainingIssues: [],
      },
    });
    history.finish({
      runId: 'run-invalid-root',
      executionId: 'exec-ir',
      status: 'completed',
      result: null,
      error: null,
      cleanupErrors: [],
    });
  } finally {
    history.close();
  }

  const baseUrl = await startTestServer(t, dbPath);
  const { requestedPaths } = withBaseFetch(t, baseUrl);
  const dom = mountReactDom(t, {
    url: `${baseUrl}/runs/run-invalid-root?page=0`,
  });
  const { App } = await loadBundledModule({
    entryPoint: 'apps/web/src/app.tsx',
    externals: buildTestExternals(dom),
    guard: isAppModule,
    errorMessage: 'App 模块导出不符合预期',
  });

  dom.render(dom.createElement(App));

  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 120));
  });

  // 详情加载完成后保持原路径与非法查询参数，不被自动聚焦 replace 静默覆盖
  assert.equal(dom.window.location.pathname, '/runs/run-invalid-root');
  assert.equal(dom.window.location.search, '?page=0');
  assert.match(dom.container.textContent ?? '', /Invalid root detail query/);

  // 主区持续展示非破坏性错误横幅与“重置为首页”入口
  const invalidBanner = dom.container.querySelector(
    '[data-testid="detail-invalid-query-banner"]',
  );
  assert.ok(invalidBanner);
  assert.match(invalidBanner.textContent ?? '', /page/);
  const resetLink = invalidBanner.querySelector('a[href="/"]');
  assert.ok(resetLink);
  assert.match(resetLink.textContent ?? '', /重置为首页/);

  // 不触发多余的 /api/runs 目录查询请求
  assert.equal(
    requestedPaths.filter((p) => p.startsWith('/api/runs?')).length,
    0,
  );

  // 点击“重置为首页”恢复至正常列表页
  dom.act(() => {
    resetLink.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(dom.window.location.pathname, '/');
  assert.equal(dom.window.location.search, '');
  assert.equal(
    dom.container.querySelector('[data-testid="detail-invalid-query-banner"]'),
    null,
  );
});

await test('App 回归：离开运行详情路由时重置 mobileSidebarOpen，再进入详情页不复现上次展开态', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-drawer-reset-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');

  const history = openHistory(dbPath);
  try {
    history.start({
      runId: 'run-drawer-1',
      executionId: 'exec-drawer-1',
      checkout: '/repo/alpha',
      project: 'Alpha',
      workflow: 'build',
      request: { version: 2, text: 'Drawer reset run' },
      config: {},
      specification: null,
    });
    const stage = history.beginStage(
      'run-drawer-1',
      'exec-drawer-1',
      'builder',
      1,
    );
    history.finishStage(stage, {
      status: 'completed',
      result: {
        role: 'builder',
        summary: 'done',
        commitMessage: 'feat: drawer',
        scopeExtensions: [],
        remainingIssues: [],
      },
    });
    history.finish({
      runId: 'run-drawer-1',
      executionId: 'exec-drawer-1',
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
  const dom = mountReactDom(t, { url: `${baseUrl}/runs/run-drawer-1` });
  const { App } = await loadBundledModule({
    entryPoint: 'apps/web/src/app.tsx',
    externals: buildTestExternals(dom),
    guard: isAppModule,
    errorMessage: 'App 模块导出不符合预期',
  });

  dom.render(dom.createElement(App));

  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 120));
  });

  // 初始位于详情路由：顶栏目录开关收起，抽屉未展开
  const openBtn = dom.container.querySelector(
    'header button[aria-label="打开运行目录"]',
  );
  assert.ok(openBtn);
  assert.equal(openBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(
    dom.container.querySelector('[role="dialog"][aria-label="运行目录抽屉"]'),
    null,
  );

  // 点击顶栏按钮展开窄屏运行目录抽屉
  dom.act(() => {
    openBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });
  assert.equal(openBtn.getAttribute('aria-expanded'), 'true');
  assert.ok(
    dom.container.querySelector('[role="dialog"][aria-label="运行目录抽屉"]'),
  );

  // 离开详情路由回到首页
  const homeLink = dom.container.querySelector('header a[href="/"]');
  assert.ok(homeLink);
  dom.act(() => {
    homeLink.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 100));
  });
  assert.equal(dom.window.location.pathname, '/');
  assert.equal(
    dom.container.querySelector('header button[aria-label="打开运行目录"]'),
    null,
  );
  assert.equal(
    dom.container.querySelector('[role="dialog"][aria-label="运行目录抽屉"]'),
    null,
  );

  // 再次进入详情路由：抽屉必须保持收起态而非复现上次展开态
  const runLink = dom.container.querySelector(
    'tbody a[href="/runs/run-drawer-1"]',
  );
  assert.ok(runLink);
  dom.act(() => {
    runLink.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 120));
  });
  assert.match(dom.window.location.pathname, /^\/runs\/run-drawer-1/);
  const reopenedBtn = dom.container.querySelector(
    'header button[aria-label="打开运行目录"]',
  );
  assert.ok(reopenedBtn);
  assert.equal(reopenedBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(
    dom.container.querySelector('[role="dialog"][aria-label="运行目录抽屉"]'),
    null,
  );
});
