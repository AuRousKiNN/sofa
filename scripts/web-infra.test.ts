import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

async function loadWebModule<T>(entryPoint: string): Promise<T> {
  const result = await build({
    entryPoints: [resolve(entryPoint)],
    write: false,
    bundle: true,
    format: 'cjs',
    platform: 'node',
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

function withBaseFetch(t: TestContext, baseUrl: string): void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    originalFetch(
      typeof input === 'string' ? new URL(input, baseUrl) : input,
      init,
    );
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
}

interface ApiErrorShape extends Error {
  kind: string;
  status: number | null;
  code: string;
}

interface ApiModule {
  isApiError: (value: unknown) => value is ApiErrorShape;
  isAbortError: (value: unknown) => boolean;
  formatApiErrorMessage: (error: unknown, fallback?: string) => string;
  isRunId: (value: unknown) => boolean;
  parseRunId: (value: unknown) => string;
  isAttemptId: (value: unknown) => boolean;
  parseAttemptId: (value: unknown) => string;
  isCommandId: (value: unknown) => boolean;
  parseCommandId: (value: unknown) => string;
  fetchProjects: (signal: AbortSignal) => Promise<{
    projects: Array<{
      kind: 'explicit' | 'checkout';
      id: string;
      runCount: number;
      checkouts: Array<{ checkout: string; runCount: number }>;
    }>;
  }>;
  fetchRuns: (
    params: {
      page?: number;
      pageSize?: number;
      project?: { kind: 'explicit' | 'checkout'; id: string } | null;
      checkout?: string | null;
    },
    signal: AbortSignal,
  ) => Promise<{
    page: number;
    pageSize: number;
    total: number;
    runs: Array<{
      id: string;
      project: string | null;
      usage: unknown;
      status: string;
    }>;
  }>;
  fetchRunDetail: (
    runId: string,
    signal: AbortSignal,
  ) => Promise<{
    id: string;
    project: string | null;
    stages: Array<{ id: string; attempts: Array<{ id: string }> }>;
  }>;
  fetchAttemptDetail: (
    params: { runId: string; attemptId: string },
    signal: AbortSignal,
  ) => Promise<{
    runId: string;
    attempt: { id: string; result: unknown };
    reviewBase: unknown;
  }>;
  fetchRunEvents: (
    params: {
      runId: string;
      after?: number;
      limit?: number;
      attemptId?: string;
    },
    signal: AbortSignal,
  ) => Promise<{
    events: Array<{ id: number }>;
    nextCursor: number;
    hasMore: boolean;
  }>;
  fetchLogCommands: (
    runId: string,
    signal: AbortSignal,
  ) => Promise<{
    commands: Array<{ id: string; name: string }>;
  }>;
  fetchLogChunk: (
    params: {
      runId: string;
      command: string;
      stream?: 'stdout' | 'stderr';
      offset?: number;
      limit?: number;
    },
    signal: AbortSignal,
  ) => Promise<{
    command: string;
    stream: string;
    offset: number;
    bytesRead: number;
    nextOffset: number;
    text: string;
  }>;
}

await test('L1 API 客户端解析 6 组只读接口并兼容 v2 历史与错误分级', async (t) => {
  const api = await loadWebModule<ApiModule>('apps/web/src/api/index.ts');
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-api-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // 1. 缺库时分级为 503 unavailable / history_unavailable
  const missingDbPath = join(root, 'missing.db');
  const baseUrl = await startTestServer(t, missingDbPath);
  withBaseFetch(t, baseUrl);

  const ac = new AbortController();
  await assert.rejects(
    () => api.fetchProjects(ac.signal),
    (err: unknown) => {
      assert.ok(api.isApiError(err));
      assert.equal(err.kind, 'unavailable');
      assert.equal(err.status, 503);
      assert.equal(err.code, 'history_unavailable');
      return true;
    },
  );

  // 2. 创建真实 v3 历史记录，验证 projects / runs / detail / attempt / events / logs
  const dbPath = join(root, 'history.db');
  const logDir = join(root, 'runs', 'run-1');
  mkdirSync(logDir, { recursive: true });
  const stdoutPath = join(logDir, 'cmd-1.stdout.log');
  const stderrPath = join(logDir, 'cmd-1.stderr.log');
  writeFileSync(stdoutPath, 'hello log chunk\n');
  writeFileSync(stderrPath, '');

  const history = openHistory(dbPath);
  let attemptId: string;
  try {
    history.start({
      runId: 'run-1',
      executionId: 'exec-1',
      checkout: '/repo/shop ',
      project: 'Shop',
      workflow: 'build',
      request: { version: 2, text: 'Build feature' },
      config: {},
      specification: null,
    });
    const stage = history.beginStage('run-1', 'exec-1', 'builder', 1);
    attemptId = stage.attemptId;
    history.startCommand({
      id: 'cmd-1',
      attemptId,
      ordinal: 1,
      name: 'pnpm test',
      command: 'pnpm',
      args: ['test'],
      cwd: '/repo/shop ',
      stdout: stdoutPath,
      stderr: stderrPath,
    });
    history.finishCommand('cmd-1', {
      status: 'exited',
      pid: 123,
      exitCode: 0,
      signal: null,
      error: null,
      cleanupErrors: [],
      outputComplete: true,
      exitObserved: true,
    });
    history.recordEvent(attemptId, {
      identity: 'tool:item-1:completed',
      kind: 'tool',
      visible: true,
      data: {
        kind: 'tool',
        phase: 'completed',
        threadId: 'th-1',
        turnId: 'turn-1',
        itemId: 'item-1',
        name: 'pwd',
        status: 'completed',
        observedAt: '2026-11-24T00:00:02.000Z',
        startedAt: '2026-11-24T00:00:01.000Z',
        completedAt: '2026-11-24T00:00:02.000Z',
        inputSummary: 'pwd',
        resultSummary: '/repo/shop ',
        details: { exitCode: 0 },
      },
    });
    history.finishStage(stage, {
      status: 'completed',
      result: {
        role: 'builder',
        input: 'do work',
        instructions: 'follow rules',
        settings: { model: 'gpt-5' },
        executable: 'codex',
        version: '1.0.0',
        threadId: 'th-1',
        actual: { model: 'gpt-5', modelProvider: 'openai' },
        turns: [{ reply: 'ok', validationError: null }],
        usage: { modelContextWindow: 200000, total: { totalTokens: 123 } },
        result: {
          role: 'builder',
          commitMessage: 'feat: x',
          summary: 'done',
          scopeExtensions: [],
          remainingIssues: [],
        },
        protection: { checked: true, violations: [] },
        error: null,
      },
    });
  } finally {
    history.close();
  }

  const liveUrl = await startTestServer(t, dbPath);
  withBaseFetch(t, liveUrl);

  const projects = await api.fetchProjects(ac.signal);
  assert.equal(projects.projects.length, 1);
  assert.equal(projects.projects[0]?.kind, 'explicit');
  assert.equal(projects.projects[0]?.id, 'Shop');

  const runsPage = await api.fetchRuns(
    {
      page: 1,
      pageSize: 25,
      project: { kind: 'explicit', id: 'Shop' },
      checkout: '/repo/shop ',
    },
    ac.signal,
  );
  assert.equal(runsPage.total, 1);
  assert.equal(runsPage.runs[0]?.id, 'run-1');
  assert.ok(Array.isArray(runsPage.runs[0]?.usage));

  const detail = await api.fetchRunDetail('run-1', ac.signal);
  assert.equal(detail.id, 'run-1');
  assert.equal(detail.stages[0]?.attempts[0]?.id, attemptId);

  const attempt = await api.fetchAttemptDetail(
    {
      runId: api.parseRunId('run-1'),
      attemptId: api.parseAttemptId(attemptId),
    },
    ac.signal,
  );
  assert.equal(attempt.runId, 'run-1');
  assert.equal(attempt.attempt.id, attemptId);
  assert.equal(api.isRunId(''), false);
  assert.equal(api.isRunId('run-1'), true);
  assert.equal(api.formatApiErrorMessage(new Error('boom')), 'boom');
  assert.equal(api.formatApiErrorMessage(null, 'fallback'), 'fallback');

  const events = await api.fetchRunEvents(
    { runId: 'run-1', attemptId },
    ac.signal,
  );
  assert.equal(events.events.length, 1);
  assert.equal(events.hasMore, false);

  const commands = await api.fetchLogCommands('run-1', ac.signal);
  assert.equal(commands.commands.length, 1);
  assert.equal(commands.commands[0]?.id, 'cmd-1');

  const chunk = await api.fetchLogChunk(
    { runId: 'run-1', command: 'cmd-1', stream: 'stdout', offset: 0 },
    ac.signal,
  );
  assert.equal(chunk.text, 'hello log chunk\n');
  assert.equal(chunk.nextOffset, 16);

  // 404 分级
  await assert.rejects(
    () => api.fetchRunDetail('missing-run', ac.signal),
    (err: unknown) => {
      assert.ok(api.isApiError(err));
      assert.equal(err.kind, 'not_found');
      assert.equal(err.status, 404);
      assert.equal(err.code, 'run_not_found');
      return true;
    },
  );

  // 400 分级
  await assert.rejects(
    () => api.fetchRuns({ page: 0 }, ac.signal),
    (err: unknown) => {
      assert.ok(api.isApiError(err));
      assert.equal(err.kind, 'bad_request');
      assert.equal(err.status, 400);
      assert.equal(err.code, 'invalid_query');
      return true;
    },
  );

  // schema v2 历史只读兼容 (project === null)
  const v2DbPath = join(root, 'v2.db');
  const v2Db = new DatabaseSync(v2DbPath);
  v2Db.exec(readFileSync('scripts/fixtures/history-v2.sql', 'utf8'));
  v2Db
    .prepare(
      "INSERT INTO runs (id, workflow, request, checkout, specification, started_at, ended_at, status, acceptance, result, error) VALUES ('v2-run', 'scout', '{\"version\":2,\"text\":\"v2\"}', '/repo/v2', NULL, '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:01.000Z', 'completed', 'unknown', NULL, NULL)",
    )
    .run();
  v2Db.close();
  const v2Url = await startTestServer(t, v2DbPath);
  withBaseFetch(t, v2Url);
  const v2Runs = await api.fetchRuns({ page: 1, pageSize: 10 }, ac.signal);
  assert.ok(v2Runs.runs.length >= 1);
  assert.equal(v2Runs.runs[0]?.project, null);

  // AbortError 检测与 schema / network 错误分级
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    () => api.fetchProjects(aborted.signal),
    (err: unknown) => api.isAbortError(err),
  );

  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(JSON.stringify({ unexpected: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  await assert.rejects(
    () => api.fetchProjects(ac.signal),
    (err: unknown) => {
      assert.ok(api.isApiError(err));
      assert.equal(err.kind, 'schema');
      return true;
    },
  );

  globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
  await assert.rejects(
    () => api.fetchProjects(ac.signal),
    (err: unknown) => {
      assert.ok(api.isApiError(err));
      assert.equal(err.kind, 'network');
      return true;
    },
  );
});

function withHappyDom(t: TestContext, url = 'http://127.0.0.1:4173/') {
  const dom = new Window({ url });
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
    dom.close();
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

  return {
    dom,
    mount: (node: react.ReactNode) => {
      const container = dom.document.createElement('div');
      dom.document.body.appendChild(container);
      const root = reactDomClient.createRoot(container);
      roots.push(root);
      react.act(() => {
        root.render(node);
      });
      return container;
    },
  };
}

interface RouterModule {
  parseLocation: (
    pathname: string,
    search: string,
  ) => {
    target:
      | { kind: 'runs' }
      | { kind: 'run'; runId: string }
      | { kind: 'attempt'; runId: string; attemptId: string }
      | { kind: 'not_found'; pathname: string };
    query:
      | {
          valid: true;
          server: {
            project: { kind: 'explicit' | 'checkout'; id: string } | null;
            checkout: string | null;
            page: number;
            pageSize: 10 | 25 | 50 | 100;
          };
          client: {
            status: 'running' | 'completed' | 'interrupted' | null;
            acceptance: 'unknown' | 'passed' | 'failed' | null;
            workflow: string | null;
            q: string;
          };
        }
      | {
          valid: false;
          issues: string[];
        };
  };
  buildHref: (
    target:
      | { kind: 'runs' }
      | { kind: 'run'; runId: string }
      | { kind: 'attempt'; runId: string; attemptId: string },
    options?: {
      query?: unknown;
      resetQuery?: boolean;
    },
  ) => string;
  useRouter: () => {
    route: ReturnType<RouterModule['parseLocation']>;
    hrefFor: (
      target:
        | { kind: 'runs' }
        | { kind: 'run'; runId: string }
        | { kind: 'attempt'; runId: string; attemptId: string },
      options?: { resetQuery?: boolean },
    ) => string;
    push: (href: string) => void;
    replace: (href: string) => void;
  };
  Link: react.ComponentType<{
    to:
      | { kind: 'runs' }
      | { kind: 'run'; runId: string }
      | { kind: 'attempt'; runId: string; attemptId: string };
    resetQuery?: boolean;
    children?: react.ReactNode;
  }>;
}

await test('L2 路由与 URL 状态支持三条路由、zod 预校验短路、保留空格区分身份与 Link 导航', async (t) => {
  const router = await loadWebModule<RouterModule>(
    'apps/web/src/router/index.ts',
  );

  // 1. 合法路径与筛选参数解析（含大小写敏感、trailing space 保留）
  const parsed = router.parseLocation(
    '/runs/run%201/attempts/att-1',
    '?projectKind=checkout&project=%2Fremoved%2Fshop%20&checkout=%2Fremoved%2Fshop%20&page=2&pageSize=50&status=running&acceptance=unknown&workflow=build&q=fix',
  );
  assert.deepEqual(parsed.target, {
    kind: 'attempt',
    runId: 'run 1',
    attemptId: 'att-1',
  });
  assert.equal(parsed.query.valid, true);
  if (parsed.query.valid) {
    assert.deepEqual(parsed.query.server, {
      project: { kind: 'checkout', id: '/removed/shop ' },
      checkout: '/removed/shop ',
      page: 2,
      pageSize: 50,
    });
    assert.deepEqual(parsed.query.client, {
      status: 'running',
      acceptance: 'unknown',
      workflow: 'build',
      q: 'fix',
    });
  }

  // 默认 pageSize = 25，默认保留查询参数
  const defaultQuery = router.parseLocation('/', '');
  assert.equal(defaultQuery.query.valid, true);
  if (defaultQuery.query.valid) {
    assert.equal(defaultQuery.query.server.page, 1);
    assert.equal(defaultQuery.query.server.pageSize, 25);
  }

  const preservedHref = router.buildHref(
    { kind: 'run', runId: 'run-2' },
    { query: parsed.query },
  );
  assert.ok(preservedHref.startsWith('/runs/run-2?'));
  const preservedParams = new URLSearchParams(preservedHref.split('?')[1]);
  assert.equal(preservedParams.get('projectKind'), 'checkout');
  assert.equal(preservedParams.get('project'), '/removed/shop ');
  assert.equal(preservedParams.get('checkout'), '/removed/shop ');
  assert.equal(preservedParams.get('page'), '2');
  assert.equal(preservedParams.get('pageSize'), '50');
  assert.equal(preservedParams.get('status'), 'running');
  assert.equal(preservedParams.get('q'), 'fix');

  // 2. zod 预校验短路：非法参数返回 valid: false
  for (const badSearch of [
    '?page=0',
    '?pageSize=15',
    '?projectKind=explicit',
    '?projectKind=explicit&project=%20spaced%20',
    '?projectKind=checkout&project=relative/path',
    '?checkout=relative',
    '?unknown=1',
    '?page=1&page=2',
    '?status=bogus',
  ]) {
    const bad = router.parseLocation('/', badSearch);
    assert.equal(bad.query.valid, false, `expected invalid for ${badSearch}`);
  }

  // 3. useSyncExternalStore + Link + push/replace + popstate
  const { dom, mount } = withHappyDom(
    t,
    'http://127.0.0.1:4173/?projectKind=explicit&project=Shop',
  );

  let latestRouter: ReturnType<RouterModule['useRouter']> | null = null;
  function Probe() {
    latestRouter = router.useRouter();
    return react.createElement(
      'div',
      null,
      react.createElement(
        router.Link,
        { to: { kind: 'run', runId: 'r-9' } },
        'go run',
      ),
      react.createElement(
        'span',
        { 'data-testid': 'route-kind' },
        latestRouter.route.target.kind,
      ),
    );
  }

  const container = mount(react.createElement(Probe));

  const anchor = container.querySelector('a');
  assert.ok(anchor);
  assert.equal(
    anchor.getAttribute('href'),
    '/runs/r-9?projectKind=explicit&project=Shop',
  );
  assert.equal(
    container.querySelector('[data-testid="route-kind"]')?.textContent,
    'runs',
  );

  react.act(() => {
    anchor.dispatchEvent(
      new dom.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  assert.equal(dom.window.location.pathname, '/runs/r-9');
  assert.equal(
    container.querySelector('[data-testid="route-kind"]')?.textContent,
    'run',
  );

  react.act(() => {
    latestRouter?.replace(
      '/runs/r-9/attempts/a-1?projectKind=explicit&project=Shop',
    );
  });
  assert.equal(dom.window.location.pathname, '/runs/r-9/attempts/a-1');
  assert.equal(
    container.querySelector('[data-testid="route-kind"]')?.textContent,
    'attempt',
  );

  react.act(() => {
    dom.window.history.back();
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    container.querySelector('[data-testid="route-kind"]')?.textContent,
    'runs',
  );
});

interface StateModule {
  usePolling: <T>(options: {
    enabled?: boolean;
    intervalMs: number | false | ((data: T | null) => number | false);
    fetcher: (signal: AbortSignal) => Promise<T>;
    resetOnFetcherChange?: boolean;
  }) => {
    data: T | null;
    error: unknown;
    loading: boolean;
    refresh: () => void;
  };
  PollingProvider: react.ComponentType<{ children?: react.ReactNode }>;
  usePollingControl: () => {
    paused: boolean;
    status: 'live' | 'idle' | 'paused';
    activeIntervalMs: number | null;
    lastUpdatedAt: number | null;
    pause: () => void;
    resume: () => void;
    togglePaused: () => void;
    triggerRefresh: () => void;
  };
  ProjectsProvider: react.ComponentType<{ children?: react.ReactNode }>;
  useProjects: () => {
    projects: Array<{
      kind: 'explicit' | 'checkout';
      id: string;
      runCount: number;
    }>;
    explicitProjects: Array<{ kind: 'explicit' | 'checkout'; id: string }>;
    checkoutProjects: Array<{ kind: 'explicit' | 'checkout'; id: string }>;
    findProject: (identity: {
      kind: 'explicit' | 'checkout';
      id: string;
    }) => unknown;
    loading: boolean;
    error: unknown;
    refresh: () => void;
  };
  RunCatalogProvider: react.ComponentType<{ children?: react.ReactNode }>;
  useRunCatalog: () => {
    runsPage: {
      page: number;
      pageSize: number;
      total: number;
      runs: Array<{ id: string; status: string }>;
    } | null;
    invalidQueryIssues: string[];
    loading: boolean;
    error: unknown;
    refresh: () => void;
  };
}

await test('L2 usePolling 支持串行调度、AbortController 取消、requestSeq 防乱序、hidden 暂停与静默 AbortError', async (t) => {
  const state = await loadWebModule<StateModule>('apps/web/src/state/index.ts');
  const { dom, mount } = withHappyDom(t, 'http://127.0.0.1:4173/');

  let hidden = false;
  Object.defineProperty(dom.document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });

  const signals: AbortSignal[] = [];
  const resolvers: Array<{
    resolve: (v: string) => void;
    reject: (e: unknown) => void;
  }> = [];
  const latestRef: {
    current: {
      data: string | null;
      error: unknown;
      loading: boolean;
      refresh: () => void;
    } | null;
  } = { current: null };
  let setKeyExternally: ((k: string) => void) | null = null;

  function Harness() {
    const [key, setKey] = react.useState('k1');
    setKeyExternally = setKey;
    const fetcher = react.useCallback(
      (signal: AbortSignal) => {
        signals.push(signal);
        return new Promise<string>((resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
          resolvers.push({ resolve, reject });
        });
      },
      [key],
    );
    const result = state.usePolling({
      intervalMs: 40,
      fetcher,
      resetOnFetcherChange: true,
    });
    latestRef.current = result;
    return react.createElement('div', null, result.data ?? 'empty');
  }

  mount(react.createElement(Harness));
  assert.equal(signals.length, 1);
  assert.equal(signals[0]?.aborted, false);

  // 切换 fetcher (k1 -> k2)：旧请求应立即 abort，且旧响应即使非 AbortError 也会被 requestSeq 丢弃
  react.act(() => {
    setKeyExternally?.('k2');
  });
  assert.equal(signals[0]?.aborted, true);
  assert.equal(signals.length, 2);

  await react.act(async () => {
    resolvers[1]?.resolve('second-ok');
    await Promise.resolve();
  });
  // 模拟乱序晚到的第 1 次响应（绕过 AbortError 检验 requestSeq）
  await react.act(async () => {
    resolvers[0]?.resolve('stale-first');
    await Promise.resolve();
  });
  assert.equal(latestRef.current?.data, 'second-ok');
  assert.equal(latestRef.current?.error, null);

  // 串行调度：等待超过 40ms 才应发出第 3 次请求
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  assert.equal(signals.length, 3);

  // document.hidden = true 时中止在途请求并暂停
  hidden = true;
  react.act(() => {
    dom.document.dispatchEvent(new dom.Event('visibilitychange'));
  });
  assert.equal(signals[2]?.aborted, true);
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 70));
  });
  assert.equal(signals.length, 3);
  assert.equal(latestRef.current?.error, null);

  // 切回可见立即刷新
  hidden = false;
  react.act(() => {
    dom.document.dispatchEvent(new dom.Event('visibilitychange'));
  });
  assert.equal(signals.length, 4);
  await react.act(async () => {
    resolvers[3]?.resolve('resumed-ok');
    await Promise.resolve();
  });
  assert.equal(latestRef.current?.data, 'resumed-ok');
});

await test('L2 共享状态层：非法 URL 短路、客户端筛选不重拉、自适应轮询与 503 自动恢复', async (t) => {
  const { router, state, api } = await loadCombinedWebModules<{
    router: RouterModule;
    state: StateModule;
    api: ApiModule;
  }>({
    router: 'apps/web/src/router/index.ts',
    state: 'apps/web/src/state/index.ts',
    api: 'apps/web/src/api/index.ts',
  });

  const root = mkdtempSync(join(tmpdir(), 'sofa-web-state-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');
  const url = await startTestServer(t, dbPath);

  const requestedPaths: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const reqUrl =
      typeof input === 'string'
        ? new URL(input, url)
        : input instanceof URL
          ? input
          : new URL(input.url, url);
    requestedPaths.push(`${reqUrl.pathname}${reqUrl.search}`);
    return originalFetch(reqUrl, init);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const { mount } = withHappyDom(t, `${url}/?page=0`);

  let pollingCtrl: ReturnType<StateModule['usePollingControl']> | null = null;
  let projectsCtx: ReturnType<StateModule['useProjects']> | null = null;
  let catalogCtx: ReturnType<StateModule['useRunCatalog']> | null = null;
  let routerCtrl: ReturnType<RouterModule['useRouter']> | null = null;

  function AppProbe() {
    routerCtrl = router.useRouter();
    pollingCtrl = state.usePollingControl();
    projectsCtx = state.useProjects();
    catalogCtx = state.useRunCatalog();
    return react.createElement('div', null, 'probe');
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
          react.createElement(AppProbe),
        ),
      ),
    ),
  );

  // 等待首轮请求完成
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

  // 1. 非法 URL (?page=0) 短路 /api/runs，不发请求
  assert.ok(catalogCtx!.invalidQueryIssues.length > 0);
  assert.equal(
    requestedPaths.filter((p) => p.startsWith('/api/runs')).length,
    0,
  );
  // /api/projects 应拿到 503 unavailable
  assert.ok(api.isApiError(projectsCtx!.error));
  assert.equal(projectsCtx!.error.kind, 'unavailable');

  // 2. 创建数据库（含 1 条 running 运行），切到合法 URL 后恢复 200 且切至 1500ms live 轮询
  const history = openHistory(dbPath);
  try {
    history.start({
      runId: 'run-live',
      executionId: 'exec-live',
      checkout: '/repo/a',
      project: 'Alpha',
      workflow: 'build',
      request: { version: 2, text: 'live' },
      config: {},
      specification: null,
    });
  } finally {
    history.close();
  }

  react.act(() => {
    routerCtrl!.push('/?page=1&pageSize=25');
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  react.act(() => {
    pollingCtrl!.triggerRefresh();
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

  assert.deepEqual(catalogCtx!.invalidQueryIssues, []);
  assert.equal(catalogCtx!.error, null);
  assert.equal(catalogCtx!.runsPage?.total, 1);
  assert.equal(projectsCtx!.error, null);
  assert.equal(projectsCtx!.explicitProjects.length, 1);
  assert.ok(projectsCtx!.findProject({ kind: 'explicit', id: 'Alpha' }));
  assert.equal(pollingCtrl!.status, 'live');
  assert.equal(pollingCtrl!.activeIntervalMs, 1500);

  // 3. 仅改变客户端快捷筛选 (?status=running&q=live) 不触发 /api/runs 重拉
  const runsFetchCountBeforeClientFilter = requestedPaths.filter((p) =>
    p.startsWith('/api/runs'),
  ).length;
  react.act(() => {
    routerCtrl!.push('/?status=running&q=live');
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  const runsFetchCountAfterClientFilter = requestedPaths.filter((p) =>
    p.startsWith('/api/runs'),
  ).length;
  assert.equal(
    runsFetchCountAfterClientFilter,
    runsFetchCountBeforeClientFilter,
  );

  // 4. 运行结束后刷新，轮询自动降频至 10000ms idle
  const historyDone = openHistory(dbPath);
  try {
    historyDone.finish({
      runId: 'run-live',
      executionId: 'exec-live',
      status: 'completed',
      result: null,
      error: null,
      cleanupErrors: [],
    });
  } finally {
    historyDone.close();
  }
  react.act(() => {
    pollingCtrl!.triggerRefresh();
  });
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(pollingCtrl!.status, 'idle');
  assert.equal(pollingCtrl!.activeIntervalMs, 10_000);

  // 5. 手动暂停切为 paused
  react.act(() => {
    pollingCtrl!.pause();
  });
  assert.equal(pollingCtrl!.paused, true);
  assert.equal(pollingCtrl!.status, 'paused');
});
