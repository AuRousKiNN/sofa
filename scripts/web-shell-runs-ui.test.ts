import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { compileFunction } from 'node:vm';
import { build } from 'esbuild';
import * as react from 'react';
import type * as ReactDomClient from 'react-dom/client';
import { Window } from 'happy-dom';

type DispatchableElement = {
  dispatchEvent(event: unknown): boolean;
};

const cjsRequire = createRequire(import.meta.url);

function getExternals(): Map<string, unknown> {
  return new Map<string, unknown>([
    ['react', cjsRequire('react')],
    ['react/jsx-runtime', cjsRequire('react/jsx-runtime')],
    ['react-dom', cjsRequire('react-dom')],
    ['react-dom/client', cjsRequire('react-dom/client')],
  ]);
}

async function loadFeatureModule<T>(entryPoint: string): Promise<T> {
  const externals = getExternals();
  const result = await build({
    entryPoints: [resolve(entryPoint)],
    write: false,
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    external: [...externals.keys()],
  });
  const output = result.outputFiles[0];
  assert.ok(output, `expected bundled output for ${entryPoint}`);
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

function mountDom(t: TestContext) {
  const win = new Window({ url: 'http://localhost/' });
  const keys = [
    'window',
    'document',
    'navigator',
    'location',
    'history',
    'Event',
    'InputEvent',
    'MouseEvent',
    'KeyboardEvent',
    'CustomEvent',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'Element',
    'Node',
  ] as const;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: Reflect.get(win, key),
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

  const container = win.document.createElement('div');
  win.document.body.appendChild(container);
  const reactDomClient = cjsRequire(
    'react-dom/client',
  ) as typeof ReactDomClient;
  const root = reactDomClient.createRoot(container);

  let unmounted = false;
  const unmount = (): void => {
    if (unmounted) return;
    unmounted = true;
    react.act(() => {
      root.unmount();
    });
  };

  t.after(async () => {
    unmount();
    await win.happyDOM.close();
    for (const key of keys) {
      const desc = previous.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        Reflect.deleteProperty(globalThis, key);
      }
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

  return {
    window: win,
    document: win.document,
    container,
    render: (element: react.ReactElement) => {
      react.act(() => {
        root.render(element);
      });
    },
    unmount,
  };
}

function setInputValue(
  win: Window,
  input: DispatchableElement,
  value: string,
): void {
  const descriptor = Object.getOwnPropertyDescriptor(
    win.HTMLInputElement.prototype,
    'value',
  );
  if (descriptor?.set) {
    descriptor.set.call(input, value);
  }
  input.dispatchEvent(new win.InputEvent('input', { bubbles: true }));
  input.dispatchEvent(new win.Event('change', { bubbles: true }));
}

function setSelectValue(
  win: Window,
  select: DispatchableElement,
  value: string,
): void {
  const descriptor = Object.getOwnPropertyDescriptor(
    win.HTMLSelectElement.prototype,
    'value',
  );
  if (descriptor?.set) {
    descriptor.set.call(select, value);
  }
  select.dispatchEvent(new win.Event('change', { bubbles: true }));
}

function createShellHeader(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    homeHref: '/?pageSize=25',
    allProjectsHref: '/?pageSize=25',
    allProjectsSelected: false,
    selectedProject: { kind: 'explicit', id: 'Alpha/Core' },
    selectedProjectLabel: 'Alpha/Core',
    projectSearch: '',
    projectGroups: [
      {
        kind: 'explicit',
        label: '显式项目',
        options: [
          {
            key: 'explicit:Alpha/Core',
            kind: 'explicit',
            id: 'Alpha/Core',
            label: 'Alpha/Core',
            typeLabel: '项目',
            runCount: 12,
            selected: true,
            href: '/?projectKind=explicit&project=Alpha%2FCore&pageSize=25',
          },
        ],
      },
      {
        kind: 'checkout',
        label: '按路径单列',
        options: [
          {
            key: 'checkout:/tmp/repo space ',
            kind: 'checkout',
            id: '/tmp/repo space ',
            label: '/tmp/repo space ',
            typeLabel: '路径',
            runCount: 3,
            selected: false,
            href: '/?projectKind=checkout&project=%2Ftmp%2Frepo%20space%20&pageSize=25',
          },
        ],
      },
    ],
    totalProjectCount: 2,
    matchedProjectCount: 2,
    projectsLoading: false,
    projectsError: null,
    checkoutFilter: {
      projectId: 'Alpha/Core',
      selectedCheckout: '/Users/dev/work/alpha/main',
      allHref: '/?projectKind=explicit&project=Alpha%2FCore&pageSize=25',
      options: [
        {
          checkout: '/Users/dev/work/alpha/main',
          label: '/Users/.../alpha/main',
          fullPath: '/Users/dev/work/alpha/main',
          runCount: 8,
          selected: true,
          href: '/?projectKind=explicit&project=Alpha%2FCore&checkout=%2FUsers%2Fdev%2Fwork%2Falpha%2Fmain&pageSize=25',
        },
        {
          checkout: '/Users/dev/work/alpha/wt-fix',
          label: '/Users/.../alpha/wt-fix',
          fullPath: '/Users/dev/work/alpha/wt-fix',
          runCount: 4,
          selected: false,
          href: '/?projectKind=explicit&project=Alpha%2FCore&checkout=%2FUsers%2Fdev%2Fwork%2Falpha%2Fwt-fix&pageSize=25',
        },
      ],
    },
    crossProjectCheckout: null,
    polling: {
      status: 'live',
      statusLabel: '实时轮询',
      activeIntervalMs: 1500,
      intervalLabel: '1.5s',
      lastUpdatedAt: 1700000000000,
      lastUpdatedLabel: '20:00:00',
      paused: false,
      hidden: false,
    },
    ...overrides,
  };
}

await test('ShellView renders TopBar, grouped Project Switcher Combobox, Workspace Sub-Filter, Polling Pill, and Cross-Project Checkout Banner', async (t) => {
  const dom = mountDom(t);
  const { ShellView } = await loadFeatureModule<{
    ShellView: react.FC<Record<string, unknown>>;
  }>('apps/web/src/features/shell/index.ts');

  const events: string[] = [];
  const callbacks = {
    onProjectSearchChange: (search: string) => {
      events.push(`search:${search}`);
    },
    onSelectProject: (project: { kind: string; id: string } | null) => {
      events.push(
        `project:${project ? `${project.kind}:${project.id}` : 'all'}`,
      );
    },
    onSelectCheckout: (checkout: string | null) => {
      events.push(`checkout:${checkout ?? 'all'}`);
    },
    onClearCheckoutHistory: () => {
      events.push('clear-checkout-history');
    },
    onRefresh: () => {
      events.push('refresh');
    },
    onTogglePaused: () => {
      events.push('toggle-paused');
    },
  };

  dom.render(
    react.createElement(
      ShellView,
      { header: createShellHeader(), callbacks },
      react.createElement('div', { 'data-testid': 'shell-body' }, '内容区'),
    ),
  );

  // Brand home link
  const homeLink = dom.container.querySelector('a[href="/?pageSize=25"]');
  assert.ok(homeLink);
  assert.match(homeLink.textContent ?? '', /SOFA/);

  // Polling pill displays status, interval, lastUpdated, and triggers refresh/pause
  assert.match(dom.container.textContent ?? '', /实时轮询/);
  assert.match(dom.container.textContent ?? '', /1\.5s/);
  assert.match(dom.container.textContent ?? '', /20:00:00/);

  const refreshBtn = dom.container.querySelector(
    'button[aria-label="立即刷新"]',
  );
  assert.ok(refreshBtn);
  react.act(() => {
    refreshBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });

  const pauseBtn = dom.container.querySelector(
    'button[aria-label="暂停自动轮询"]',
  );
  assert.ok(pauseBtn);
  react.act(() => {
    pauseBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });

  assert.deepEqual(events, ['refresh', 'toggle-paused']);

  // Project Switcher Combobox trigger & popover
  const trigger = dom.container.querySelector(
    '[data-testid="project-switcher-trigger"]',
  );
  assert.ok(trigger);
  assert.equal(trigger.getAttribute('role'), 'combobox');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');

  react.act(() => {
    trigger.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert.match(dom.container.textContent ?? '', /显式项目/);
  assert.match(dom.container.textContent ?? '', /按路径单列/);

  // Exact case and trailing space preserved in option
  const checkoutOption = dom.container.querySelector(
    'a[href="/?projectKind=checkout&project=%2Ftmp%2Frepo%20space%20&pageSize=25"]',
  );
  assert.ok(checkoutOption);
  assert.ok(
    (checkoutOption.textContent ?? '').includes('/tmp/repo space '),
    'expected trailing space in checkout project label to be preserved',
  );
  assert.match(checkoutOption.textContent ?? '', /路径/);
  assert.match(checkoutOption.textContent ?? '', /3/);

  // Live keyword search input
  const searchInput = dom.container.querySelector(
    'input[aria-label="筛选项目"]',
  );
  assert.ok(searchInput);
  react.act(() => {
    setInputValue(dom.window, searchInput, 'Alpha/');
  });
  assert.ok(events.includes('search:Alpha/'));

  // Clicking project option calls onSelectProject
  react.act(() => {
    checkoutOption.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  assert.ok(events.includes('project:checkout:/tmp/repo space '));

  // Workspace Sub-Filter bar (multi-workspace explicit project)
  const wtOption = dom.container.querySelector(
    'a[title="/Users/dev/work/alpha/wt-fix"]',
  );
  assert.ok(wtOption);
  assert.match(wtOption.textContent ?? '', /\/Users\/\.\.\.\/alpha\/wt-fix/);
  react.act(() => {
    wtOption.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  assert.ok(events.includes('checkout:/Users/dev/work/alpha/wt-fix'));

  // Cross-project ?checkout= banner with one-click clear
  dom.render(
    react.createElement(ShellView, {
      header: createShellHeader({
        selectedProject: null,
        allProjectsSelected: true,
        selectedProjectLabel: '全部项目',
        checkoutFilter: null,
        crossProjectCheckout: {
          title: '路径历史（跨项目）',
          checkout: '/legacy/path/repo ',
          displayPath: '/legacy/path/repo ',
          clearHref: '/?pageSize=25',
        },
      }),
      callbacks,
    }),
  );

  assert.match(dom.container.textContent ?? '', /路径历史（跨项目）/);
  const clearLink = dom.container.querySelector(
    'a[aria-label="清除路径历史筛选"]',
  );
  assert.ok(clearLink);
  react.act(() => {
    clearLink.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  assert.ok(events.includes('clear-checkout-history'));
});

function createRunIndexRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'run_0123456789abcdef',
    shortId: 'run_0123',
    href: '/runs/run_0123456789abcdef?pageSize=25',
    workflow: 'deliver',
    status: 'completed',
    statusPresentation: {
      status: 'completed',
      tone: 'success',
      label: '已完成',
      category: 'execution',
      categoryLabel: '执行状态',
    },
    acceptance: 'failed',
    acceptancePresentation: {
      status: 'failed',
      tone: 'danger',
      label: '未通过',
      category: 'judgment',
      categoryLabel: '验收结论',
    },
    requestSummary: '修复运行列表筛选范围计数',
    displayTitle: '修复运行列表筛选范围计数',
    error: '质量检查失败：eslint 存在 2 个错误',
    project: 'sofa',
    projectKind: 'explicit',
    projectLabel: 'sofa',
    checkout: '/Users/dev/sofa/main',
    checkoutDisplay: '/Users/.../sofa/main',
    stageProgress: {
      completed: 3,
      total: 5,
      running: 0,
      interrupted: 0,
      pending: 2,
    },
    stageProgressPct: 60,
    elapsedMs: 125_000,
    elapsedLabel: '2m 5s',
    startedAt: '2026-11-24T12:00:00.000Z',
    startedAtLabel: '11-24 20:00:00',
    totalTokens: 48_200,
    totalTokensLabel: '48.2K',
    simulatedUsage: false,
    ...overrides,
  };
}

function createRunIndexViewModel(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    diagnostic: { kind: 'ready' },
    refreshing: false,
    rows: [createRunIndexRow()],
    pagination: {
      page: 2,
      pageSize: 25,
      total: 80,
      totalPages: 4,
      canPrevPage: true,
      canNextPage: true,
    },
    filters: {
      status: 'completed',
      acceptance: null,
      workflow: null,
      q: '',
      workflowOptions: ['deliver', 'plan'],
    },
    scope: {
      matchedCount: 1,
      pageCount: 25,
      totalCount: 80,
      hasActiveClientFilters: true,
      hasActiveServerScope: false,
      summaryText: '本页匹配 1 / 25 条（总计 80 条，仅筛选当前页）',
    },
    ...overrides,
  };
}

await test('RunIndexView renders compact table, client quick filters, scope strip, pagination, and graded diagnostic states', async (t) => {
  const dom = mountDom(t);
  const { RunIndexView } = await loadFeatureModule<{
    RunIndexView: react.FC<Record<string, unknown>>;
  }>('apps/web/src/features/run-index/index.ts');

  const events: string[] = [];
  const callbacks = {
    onPageChange: (page: number) => {
      events.push(`page:${page}`);
    },
    onPageSizeChange: (size: number) => {
      events.push(`pageSize:${size}`);
    },
    onSwitchToPageSize100: () => {
      events.push('switch-100');
    },
    onStatusFilterChange: (status: string | null) => {
      events.push(`status:${status ?? 'all'}`);
    },
    onAcceptanceFilterChange: (acceptance: string | null) => {
      events.push(`acceptance:${acceptance ?? 'all'}`);
    },
    onWorkflowFilterChange: (workflow: string | null) => {
      events.push(`workflow:${workflow ?? 'all'}`);
    },
    onSearchQueryChange: (q: string) => {
      events.push(`q:${q}`);
    },
    onResetFilters: () => {
      events.push('reset-filters');
    },
    onClearScope: () => {
      events.push('clear-scope');
    },
    onResetToFirstPage: () => {
      events.push('reset-first-page');
    },
    onResetInvalidQuery: () => {
      events.push('reset-invalid-query');
    },
    onRefresh: () => {
      events.push('refresh');
    },
  };

  const navigated: string[] = [];
  dom.render(
    react.createElement(RunIndexView, {
      viewModel: createRunIndexViewModel(),
      callbacks,
      onNavigate: (href: string) => {
        navigated.push(href);
      },
    }),
  );

  // Column order verification
  const headers = [...dom.container.querySelectorAll('thead th')].map((th) =>
    (th.textContent ?? '').trim(),
  );
  assert.deepEqual(headers, [
    '状态 / 工作流',
    '需求摘要',
    '项目 / 工作区',
    '阶段进度',
    '实现验收',
    '耗时 / 开始时间',
    'Token 用量',
  ]);

  // Row content: every cell wraps its content in a semantic <a href> link (middle-click / Cmd-click safe)
  const cells = [...dom.container.querySelectorAll('tbody tr:first-child td')];
  assert.equal(cells.length, 7);
  for (const cell of cells) {
    const cellLink = cell.querySelector(
      'a[href="/runs/run_0123456789abcdef?pageSize=25"]',
    );
    assert.ok(cellLink, 'each table cell must contain a semantic <a href>');
  }

  const titleLink = cells[1]?.querySelector(
    'a[href="/runs/run_0123456789abcdef?pageSize=25"]',
  );
  assert.ok(titleLink);
  assert.match(titleLink.textContent ?? '', /修复运行列表筛选范围计数/);

  // Plain left-click calls onNavigate; Cmd/Ctrl-click or middle-click does not intercept
  const lastCellLink = cells[6]?.querySelector('a');
  assert.ok(lastCellLink);
  react.act(() => {
    lastCellLink.dispatchEvent(
      new dom.window.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button: 0,
        metaKey: true,
      }),
    );
  });
  assert.deepEqual(navigated, []);
  react.act(() => {
    lastCellLink.dispatchEvent(
      new dom.window.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button: 0,
      }),
    );
  });
  assert.deepEqual(navigated, ['/runs/run_0123456789abcdef?pageSize=25']);

  const errorEl = dom.container.querySelector(
    'tbody [title="质量检查失败：eslint 存在 2 个错误"]',
  );
  assert.ok(errorEl);
  assert.match(dom.container.textContent ?? '', /run_0123/);
  assert.match(dom.container.textContent ?? '', /3\/5/);
  assert.match(dom.container.textContent ?? '', /48\.2K/);

  // Scope count strip + switch to 100/page + reset filters
  assert.match(
    dom.container.textContent ?? '',
    /本页匹配 1 \/ 25 条（总计 80 条，仅筛选当前页）/,
  );

  const switch100Btn = [...dom.container.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes('切至 100 条/页'),
  );
  assert.ok(switch100Btn);
  react.act(() => {
    switch100Btn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });

  const resetBtn = [...dom.container.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes('重置筛选'),
  );
  assert.ok(resetBtn);
  react.act(() => {
    resetBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });

  // Client filter controls
  const statusSelect = dom.container.querySelector(
    'select[aria-label="按执行状态筛选"]',
  );
  assert.ok(statusSelect);
  react.act(() => {
    setSelectValue(dom.window, statusSelect, 'running');
  });

  const searchInput = dom.container.querySelector(
    'input[aria-label="在当前页搜索运行"]',
  );
  assert.ok(searchInput);
  react.act(() => {
    setInputValue(dom.window, searchInput, 'eslint');
  });

  // Server pagination controls
  const nextPageBtn = dom.container.querySelector(
    'button[aria-label="下一页"]',
  );
  assert.ok(nextPageBtn);
  react.act(() => {
    nextPageBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });

  const pageSizeSelect = dom.container.querySelector(
    'select[aria-label="每页条数"]',
  );
  assert.ok(pageSizeSelect);
  react.act(() => {
    setSelectValue(dom.window, pageSizeSelect, '50');
  });

  assert.ok(events.includes('switch-100'));
  assert.ok(events.includes('reset-filters'));
  assert.ok(events.includes('status:running'));
  assert.ok(events.includes('q:eslint'));
  assert.ok(events.includes('page:3'));
  assert.ok(events.includes('pageSize:50'));

  // Graded diagnostic states: invalid-query & empty-scope
  dom.render(
    react.createElement(RunIndexView, {
      viewModel: createRunIndexViewModel({
        diagnostic: {
          kind: 'invalid-query',
          issues: ['page 必须为正整数'],
          resetHref: '/',
        },
        rows: [],
      }),
      callbacks,
    }),
  );
  assert.ok(
    dom.container.querySelector('[data-diagnostic-kind="invalid-query"]'),
  );
  const resetInvalidLink = dom.container.querySelector('a[href="/"]');
  assert.ok(resetInvalidLink);
  react.act(() => {
    resetInvalidLink.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  assert.ok(events.includes('reset-invalid-query'));

  dom.render(
    react.createElement(RunIndexView, {
      viewModel: createRunIndexViewModel({
        diagnostic: {
          kind: 'empty-scope',
          clearScopeHref: '/?pageSize=25',
        },
        rows: [],
      }),
      callbacks,
    }),
  );
  assert.ok(
    dom.container.querySelector('[data-diagnostic-kind="empty-scope"]'),
  );
  const clearScopeLink = dom.container.querySelector('a[href="/?pageSize=25"]');
  assert.ok(clearScopeLink);
  react.act(() => {
    clearScopeLink.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  assert.ok(events.includes('clear-scope'));
});

function createRunDetailViewModel(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const runId = 'run_abcdef123456';
  const attemptRunning = 'att_running_1';
  const attemptInterrupted = 'att_interrupted_2';
  const attemptUnknown = 'att_unknown_3';

  return {
    diagnostic: { kind: 'ready' },
    refreshing: false,
    runId,
    selectedAttemptId: attemptRunning,
    defaultAttemptId: attemptRunning,
    detail: null,
    selectedStage: null,
    selectedAttempt: null,
    sameRoundGates: [],
    stageAttempts: [],
    header: {
      runId,
      shortId: 'run_abcd',
      workflow: 'deliver',
      status: 'running',
      statusPresentation: {
        status: 'running',
        tone: 'info',
        label: '运行中',
        category: 'execution',
        categoryLabel: '执行状态',
      },
      acceptance: 'unknown',
      acceptancePresentation: {
        status: 'unknown',
        tone: 'neutral',
        label: '未知',
        category: 'judgment',
        categoryLabel: '验收结论',
      },
      observation: null,
      requestSummary: '实现方案 B 轮次阶段状态矩阵',
      displayTitle: '实现方案 B 轮次阶段状态矩阵',
      specification: null,
      project: 'sofa',
      projectKind: 'explicit',
      projectLabel: 'sofa',
      checkout: '/Users/dev/sofa/main',
      checkoutDisplay: '/Users/.../sofa/main',
      startedAt: '2026-11-24T12:00:00.000Z',
      startedAtLabel: '11-24 20:00:00',
      endedAt: null,
      endedAtLabel: '未知',
      elapsedMs: 42_000,
      elapsedLabel: '42s',
      error: '阶段执行超时，等待重试',
      usageSummary: null,
      totalTokensLabel: '12.5K',
      executionCount: 2,
      stageCount: 4,
    },
    matrix: {
      columns: [
        {
          key: 'builder',
          label: '构建',
          shortLabel: '构建',
          kind: 'role',
          description: '代码实现阶段',
        },
        {
          key: 'quality',
          label: '质量检查',
          shortLabel: '质量',
          kind: 'program',
          description: '质量门禁检查',
        },
        {
          key: 'reviewer',
          label: '代码审查',
          shortLabel: '审查',
          kind: 'role',
          description: '双维度代码审查',
        },
      ],
      rows: [
        {
          round: 1,
          roundLabel: 'R1',
          cells: {
            builder: {
              stageId: 'stg_1',
              stageKey: 'builder',
              stageLabel: '构建',
              round: 1,
              status: 'running',
              statusPresentation: {
                status: 'running',
                tone: 'info',
                label: '运行中',
                category: 'execution',
                categoryLabel: '执行状态',
              },
              attemptCount: 2,
              latestAttemptId: attemptRunning,
              targetAttemptId: attemptRunning,
              selected: true,
              href: `/runs/${runId}/attempts/${attemptRunning}`,
              attempts: [],
            },
            quality: {
              stageId: 'stg_2',
              stageKey: 'quality',
              stageLabel: '质量检查',
              round: 1,
              status: 'interrupted',
              statusPresentation: {
                status: 'interrupted',
                tone: 'warning',
                label: '已中断',
                category: 'execution',
                categoryLabel: '执行状态',
              },
              attemptCount: 1,
              latestAttemptId: attemptInterrupted,
              targetAttemptId: attemptInterrupted,
              selected: false,
              href: `/runs/${runId}/attempts/${attemptInterrupted}`,
              attempts: [],
            },
            reviewer: {
              stageId: 'stg_3',
              stageKey: 'reviewer',
              stageLabel: '代码审查',
              round: 1,
              status: 'unknown',
              statusPresentation: {
                status: 'unknown',
                tone: 'neutral',
                label: '未知',
                category: 'judgment',
                categoryLabel: '审查结论',
              },
              attemptCount: 1,
              latestAttemptId: attemptUnknown,
              targetAttemptId: attemptUnknown,
              selected: false,
              href: `/runs/${runId}/attempts/${attemptUnknown}`,
              attempts: [],
            },
          },
        },
      ],
      collapsed: false,
      defaultAttemptId: attemptRunning,
      selectedAttemptId: attemptRunning,
    },
    sidebar: {
      open: false,
      q: '',
      loading: false,
      error: null,
      invalidQueryIssues: [],
      backToIndexHref: '/?pageSize=25',
      items: [
        {
          runId,
          shortId: 'run_abcd',
          pinned: true,
          pinnedLabel: '当前查看',
          active: true,
          href: `/runs/${runId}?pageSize=25`,
          status: 'running',
          statusPresentation: {
            status: 'running',
            tone: 'info',
            label: '运行中',
            category: 'execution',
            categoryLabel: '执行状态',
          },
          workflow: 'deliver',
          projectLabel: 'sofa',
          elapsedLabel: '42s',
          title: '实现方案 B 轮次阶段状态矩阵',
          showShortId: true,
          stageProgressText: '1/3',
          acceptance: 'unknown',
          acceptancePresentation: {
            status: 'unknown',
            tone: 'neutral',
            label: '未知',
            category: 'judgment',
            categoryLabel: '验收结论',
          },
        },
      ],
      pagination: {
        page: 1,
        pageSize: 25,
        total: 40,
        totalPages: 2,
        canPrevPage: false,
        canNextPage: true,
      },
    },
    ...overrides,
  };
}

await test('RunDetailView renders collapsible sidebar with pinned current item, summary header, Plan B stage matrix, and inspectorSlot', async (t) => {
  const dom = mountDom(t);
  const { RunDetailView } = await loadFeatureModule<{
    RunDetailView: react.FC<Record<string, unknown>>;
  }>('apps/web/src/features/run-detail/index.ts');

  const events: string[] = [];
  const callbacks = {
    onSelectAttempt: (attemptId: string) => {
      events.push(`attempt:${attemptId}`);
    },
    onSelectDefaultAttempt: () => {
      events.push('default-attempt');
    },
    onToggleMatrixCollapsed: () => {
      events.push('toggle-matrix');
    },
    onToggleSidebar: () => {
      events.push('toggle-sidebar');
    },
    onCloseSidebar: () => {
      events.push('close-sidebar');
    },
    onSidebarSearchChange: (q: string) => {
      events.push(`sidebar-q:${q}`);
    },
    onSidebarPageChange: (page: number) => {
      events.push(`sidebar-page:${page}`);
    },
    onRefresh: () => {
      events.push('refresh');
    },
  };

  const openVm = createRunDetailViewModel();
  const openSidebar = openVm['sidebar'] as Record<string, unknown>;
  const detailNavigated: string[] = [];

  dom.render(
    react.createElement(RunDetailView, {
      viewModel: {
        ...openVm,
        sidebar: { ...openSidebar, open: true },
      },
      callbacks,
      onNavigate: (href: string) => {
        detailNavigated.push(href);
      },
      inspectorSlot: react.createElement(
        'section',
        { 'data-testid': 'mock-inspector-slot' },
        '阶段尝试检验器插槽',
      ),
    }),
  );

  // Desktop sidebar is open: <aside> rendered with desktop collapse button
  const desktopAside = dom.container.querySelector(
    'aside[aria-label="运行目录"]',
  );
  assert.ok(desktopAside);
  const desktopCollapseBtn = desktopAside.querySelector(
    'button[aria-label="收起运行目录"]',
  );
  assert.ok(desktopCollapseBtn);
  react.act(() => {
    desktopCollapseBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });

  // Sidebar: back to home, pinned item, search, pager, mobile drawer toggle
  const backLink = desktopAside.querySelector('a[href="/?pageSize=25"]');
  assert.ok(backLink);
  assert.match(backLink.textContent ?? '', /返回首页/);
  react.act(() => {
    backLink.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  assert.deepEqual(detailNavigated, ['/?pageSize=25']);
  assert.match(dom.container.textContent ?? '', /当前查看/);

  const sidebarSearch = dom.container.querySelector(
    'input[aria-label="筛选运行目录"]',
  );
  assert.ok(sidebarSearch);
  react.act(() => {
    setInputValue(dom.window, sidebarSearch, '矩阵');
  });

  const sidebarNext = dom.container.querySelector(
    'button[aria-label="目录下一页"]',
  );
  assert.ok(sidebarNext);
  react.act(() => {
    sidebarNext.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });

  const drawerToggle = dom.container.querySelector(
    'button[aria-label="打开运行目录"]',
  );
  assert.ok(drawerToggle);
  react.act(() => {
    drawerToggle.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });

  // Summary header & error banner
  assert.match(dom.container.textContent ?? '', /实现方案 B 轮次阶段状态矩阵/);
  assert.match(dom.container.textContent ?? '', /阶段执行超时，等待重试/);

  // Plan B Round x Stage matrix cells
  const runningCell = dom.container.querySelector(
    '[data-testid="matrix-cell-1-builder"]',
  );
  assert.ok(runningCell);
  assert.equal(runningCell.getAttribute('data-status'), 'running');
  assert.equal(runningCell.getAttribute('data-selected'), 'true');
  assert.ok(runningCell.querySelector('[data-pulse="true"]'));
  assert.match(runningCell.textContent ?? '', /×2/);

  const interruptedCell = dom.container.querySelector(
    '[data-testid="matrix-cell-1-quality"]',
  );
  assert.ok(interruptedCell);
  assert.equal(interruptedCell.getAttribute('data-status'), 'interrupted');
  react.act(() => {
    interruptedCell.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });

  const unknownCell = dom.container.querySelector(
    '[data-testid="matrix-cell-1-reviewer"]',
  );
  assert.ok(unknownCell);
  assert.equal(unknownCell.getAttribute('data-status'), 'unknown');

  // Collapse matrix button
  const collapseMatrixBtn = [...dom.container.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').includes('收起矩阵'),
  );
  assert.ok(collapseMatrixBtn);
  react.act(() => {
    collapseMatrixBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });

  // Inspector slot rendered
  const slot = dom.container.querySelector(
    '[data-testid="mock-inspector-slot"]',
  );
  assert.ok(slot);
  assert.equal(slot.textContent, '阶段尝试检验器插槽');

  assert.ok(events.includes('sidebar-q:矩阵'));
  assert.ok(events.includes('sidebar-page:2'));
  assert.ok(events.includes('toggle-sidebar'));
  assert.ok(events.includes('attempt:att_interrupted_2'));
  assert.ok(events.includes('toggle-matrix'));

  // Collapsed sidebar & collapsed matrix state: desktop aside hidden, desktop expand button shown
  const vm = createRunDetailViewModel();
  const matrix = vm['matrix'] as Record<string, unknown>;
  assert.ok(matrix);
  dom.render(
    react.createElement(RunDetailView, {
      viewModel: {
        ...vm,
        matrix: { ...matrix, collapsed: true },
      },
      callbacks,
    }),
  );
  assert.equal(
    dom.container.querySelector('aside[aria-label="运行目录"]'),
    null,
  );
  const desktopExpandBtn = dom.container.querySelector(
    'button[aria-label="展开运行目录"]',
  );
  assert.ok(desktopExpandBtn);
  const prevToggleCount = events.filter((e) => e === 'toggle-sidebar').length;
  react.act(() => {
    desktopExpandBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });
  assert.equal(
    events.filter((e) => e === 'toggle-sidebar').length,
    prevToggleCount + 1,
  );
  assert.equal(
    dom.container.querySelector('[data-testid="matrix-cell-1-builder"]'),
    null,
  );
  assert.match(dom.container.textContent ?? '', /展开矩阵/);
});

await test('Pure presentation view sources enforce Props-driven boundaries, zero hardcoded hex colors, and no cross-feature imports', () => {
  const viewFiles = [
    'apps/web/src/features/shell/project-switcher.tsx',
    'apps/web/src/features/shell/polling-pill.tsx',
    'apps/web/src/features/shell/shell-view.tsx',
    'apps/web/src/features/run-index/run-index-toolbar.tsx',
    'apps/web/src/features/run-index/run-index-table.tsx',
    'apps/web/src/features/run-index/run-index-pagination.tsx',
    'apps/web/src/features/run-index/run-index-view.tsx',
    'apps/web/src/features/run-detail/run-sidebar.tsx',
    'apps/web/src/features/run-detail/run-summary-header.tsx',
    'apps/web/src/features/run-detail/stage-matrix.tsx',
    'apps/web/src/features/run-detail/run-detail-view.tsx',
  ];

  for (const relPath of viewFiles) {
    const source = readFileSync(resolve(relPath), 'utf8');
    assert.doesNotMatch(
      source,
      /#[0-9a-fA-F]{3,8}\b/,
      `hardcoded hex color found in ${relPath}`,
    );
    assert.doesNotMatch(
      source,
      /dangerouslySetInnerHTML/,
      `dangerouslySetInnerHTML found in ${relPath}`,
    );
    assert.doesNotMatch(
      source,
      /^\s*import\s+(?!type\b).*from\s+['"]\.\.\/\.\.\/(api|state|router)/m,
      `forbidden runtime api/state/router import found in ${relPath}`,
    );
    assert.doesNotMatch(
      source,
      /from\s+['"]\.\.\/(shell|run-index|run-detail|attempt-inspector)/,
      `forbidden cross-feature import found in ${relPath}`,
    );
    assert.doesNotMatch(
      source,
      /\bfetch\s*\(/,
      `forbidden fetch() call found in ${relPath}`,
    );
  }
});
