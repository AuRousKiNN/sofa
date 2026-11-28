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
import type * as React from 'react';
import * as zod from 'zod';
import { openHistory } from '../dist/modules/history/index.js';
import { serveHistory } from '../dist/modules/web/index.js';
import {
  isRecord,
  loadBundledModule,
  mountReactDom,
} from './fixtures/web-test-harness.ts';

const WEB_SRC_ROOT = resolve('apps/web/src');
const API_ONLY_EXTERNALS: ReadonlyMap<string, unknown> = new Map<
  string,
  unknown
>([['zod', zod]]);

function createInfraExternals(
  reactExternals: ReadonlyMap<string, unknown>,
): ReadonlyMap<string, unknown> {
  return new Map<string, unknown>([...reactExternals, ['zod', zod]]);
}

interface ReactHooksRuntime {
  readonly useState: typeof React.useState;
  readonly useCallback: typeof React.useCallback;
}

function isReactHooksRuntime(value: unknown): value is ReactHooksRuntime {
  return (
    isRecord(value) &&
    typeof value.useState === 'function' &&
    typeof value.useCallback === 'function'
  );
}

function getReactHooks(
  externals: ReadonlyMap<string, unknown>,
): ReactHooksRuntime {
  const reactModule: unknown = externals.get('react');
  if (!isReactHooksRuntime(reactModule)) {
    assert.fail('react 运行时缺少 useState 或 useCallback 导出');
  }
  return reactModule;
}

function requireCaptured<T>(
  box: { readonly current: T | null },
  label: string,
): T {
  assert.ok(box.current !== null, `expected ${label} to be captured`);
  return box.current;
}

function hasParseMethod(
  value: unknown,
): value is { readonly parse: (input: unknown) => unknown } {
  return isRecord(value) && typeof value.parse === 'function';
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
  attemptDetailResponseSchema: {
    parse: (input: unknown) => {
      runId: string;
      attempt: { id: string; result: unknown };
    };
  };
  agentRecordSchema: {
    parse: (input: unknown) => {
      role: string;
      settings: { model?: string };
      actual: { model?: unknown; modelProvider?: unknown } | null;
      result:
        | {
            role: 'reviewer';
            summary: string;
            approved: boolean;
            standards: {
              report: string;
              summary: string;
              findings: Array<{
                finding: string;
                evidence: string[];
                blocking: boolean;
              }>;
            };
            spec: {
              report: string;
              summary: string;
              findings: Array<{
                finding: string;
                evidence: string[];
                blocking: boolean;
              }>;
            };
          }
        | { role: 'scout' | 'planner' | 'decomposer' | 'builder' | 'retro' }
        | null;
    };
  };
}

function isApiModule(value: unknown): value is ApiModule {
  return (
    isRecord(value) &&
    typeof value.isApiError === 'function' &&
    typeof value.isAbortError === 'function' &&
    typeof value.formatApiErrorMessage === 'function' &&
    typeof value.isRunId === 'function' &&
    typeof value.parseRunId === 'function' &&
    typeof value.isAttemptId === 'function' &&
    typeof value.parseAttemptId === 'function' &&
    typeof value.isCommandId === 'function' &&
    typeof value.parseCommandId === 'function' &&
    typeof value.fetchProjects === 'function' &&
    typeof value.fetchRuns === 'function' &&
    typeof value.fetchRunDetail === 'function' &&
    typeof value.fetchAttemptDetail === 'function' &&
    typeof value.fetchRunEvents === 'function' &&
    typeof value.fetchLogCommands === 'function' &&
    typeof value.fetchLogChunk === 'function' &&
    hasParseMethod(value.attemptDetailResponseSchema) &&
    hasParseMethod(value.agentRecordSchema)
  );
}

async function loadApiModule(): Promise<ApiModule> {
  return loadBundledModule({
    entryPoint: 'apps/web/src/api/index.ts',
    externals: API_ONLY_EXTERNALS,
    stubAssets: false,
    sourceRoot: WEB_SRC_ROOT,
    isAllowedSourcePackage: (specifier) => API_ONLY_EXTERNALS.has(specifier),
    guard: isApiModule,
  });
}

await test('L1 API 客户端解析 6 组只读接口并兼容 v2 历史与错误分级', async (t) => {
  const api = await loadApiModule();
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
    replaceTargetPreservingQuery: (
      target:
        | { kind: 'runs' }
        | { kind: 'run'; runId: string }
        | { kind: 'attempt'; runId: string; attemptId: string },
      options?: {
        server?: Record<string, unknown>;
        client?: Record<string, unknown>;
      },
    ) => void;
    resetQueryTo: (
      target:
        | { kind: 'runs' }
        | { kind: 'run'; runId: string }
        | { kind: 'attempt'; runId: string; attemptId: string },
    ) => void;
  };
  Link: React.ComponentType<{
    to:
      | { kind: 'runs' }
      | { kind: 'run'; runId: string }
      | { kind: 'attempt'; runId: string; attemptId: string };
    resetQuery?: boolean;
    children?: React.ReactNode;
  }>;
}

function isRouterModule(value: unknown): value is RouterModule {
  return (
    isRecord(value) &&
    typeof value.parseLocation === 'function' &&
    typeof value.buildHref === 'function' &&
    typeof value.useRouter === 'function' &&
    typeof value.Link === 'function'
  );
}

async function loadRouterModule(
  externals: ReadonlyMap<string, unknown>,
): Promise<RouterModule> {
  return loadBundledModule({
    entryPoint: 'apps/web/src/router/index.ts',
    externals,
    stubAssets: false,
    sourceRoot: WEB_SRC_ROOT,
    isAllowedSourcePackage: (specifier) => externals.has(specifier),
    guard: isRouterModule,
  });
}

await test('L2 路由与 URL 状态支持三条路由、zod 预校验短路、保留空格区分身份与 Link 导航', async (t) => {
  const dom = mountReactDom(t, {
    url: 'http://127.0.0.1:4173/?projectKind=explicit&project=Shop',
  });
  const router = await loadRouterModule(createInfraExternals(dom.externals));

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
  let latestRouter: ReturnType<RouterModule['useRouter']> | null = null;
  function Probe() {
    latestRouter = router.useRouter();
    return dom.createElement(
      'div',
      null,
      dom.createElement(
        router.Link,
        { to: { kind: 'run', runId: 'r-9' } },
        'go run',
      ),
      dom.createElement(
        'span',
        { 'data-testid': 'route-kind' },
        latestRouter.route.target.kind,
      ),
    );
  }

  dom.render(dom.createElement(Probe));

  const anchor = dom.container.querySelector('a');
  assert.ok(anchor);
  assert.equal(
    anchor.getAttribute('href'),
    '/runs/r-9?projectKind=explicit&project=Shop',
  );
  assert.equal(
    dom.container.querySelector('[data-testid="route-kind"]')?.textContent,
    'runs',
  );

  dom.act(() => {
    anchor.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  assert.equal(dom.window.location.pathname, '/runs/r-9');
  assert.equal(
    dom.container.querySelector('[data-testid="route-kind"]')?.textContent,
    'run',
  );

  dom.act(() => {
    latestRouter?.replaceTargetPreservingQuery({
      kind: 'attempt',
      runId: 'r-9',
      attemptId: 'a-1',
    });
  });
  assert.equal(dom.window.location.pathname, '/runs/r-9/attempts/a-1');
  assert.equal(
    dom.window.location.search,
    '?projectKind=explicit&project=Shop',
  );
  assert.equal(
    dom.container.querySelector('[data-testid="route-kind"]')?.textContent,
    'attempt',
  );

  dom.act(() => {
    dom.window.history.back();
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.equal(
    dom.container.querySelector('[data-testid="route-kind"]')?.textContent,
    'runs',
  );
});

await test('L2 路由意图原语：replaceTargetPreservingQuery 在非法查询下保持 no-op，resetQueryTo 显式清理非法参数', async (t) => {
  const dom = mountReactDom(t, {
    url: 'http://127.0.0.1:4173/runs/r-bad?page=0',
  });
  const router = await loadRouterModule(createInfraExternals(dom.externals));

  const routerRef: {
    current: ReturnType<RouterModule['useRouter']> | null;
  } = { current: null };

  function InvalidQueryProbe() {
    routerRef.current = router.useRouter();
    return dom.createElement(
      'span',
      { 'data-testid': 'valid-flag' },
      String(routerRef.current.route.query.valid),
    );
  }

  dom.render(dom.createElement(InvalidQueryProbe));
  assert.equal(
    requireCaptured(routerRef, 'routerRef').route.query.valid,
    false,
  );

  // 非法查询参数下自动聚焦 / 搜索同步应直接 no-op，保留原路径与非法查询参数
  dom.act(() => {
    requireCaptured(routerRef, 'routerRef').replaceTargetPreservingQuery({
      kind: 'attempt',
      runId: 'r-bad',
      attemptId: 'att-1',
    });
  });
  assert.equal(dom.window.location.pathname, '/runs/r-bad');
  assert.equal(dom.window.location.search, '?page=0');
  assert.equal(
    requireCaptured(routerRef, 'routerRef').route.query.valid,
    false,
  );

  dom.act(() => {
    requireCaptured(routerRef, 'routerRef').replaceTargetPreservingQuery(
      { kind: 'runs' },
      { client: { q: 'search' } },
    );
  });
  assert.equal(dom.window.location.pathname, '/runs/r-bad');
  assert.equal(dom.window.location.search, '?page=0');
  assert.equal(
    dom.container.querySelector('[data-testid="valid-flag"]')?.textContent,
    'false',
  );

  // resetQueryTo 显式清理非法参数并跳转至目标路由
  dom.act(() => {
    requireCaptured(routerRef, 'routerRef').resetQueryTo({ kind: 'runs' });
  });
  assert.equal(dom.window.location.pathname, '/');
  assert.equal(dom.window.location.search, '');
  assert.equal(
    requireCaptured(routerRef, 'routerRef').route.target.kind,
    'runs',
  );
  assert.equal(requireCaptured(routerRef, 'routerRef').route.query.valid, true);
  assert.equal(
    dom.container.querySelector('[data-testid="valid-flag"]')?.textContent,
    'true',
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
  PollingProvider: React.ComponentType<{ children?: React.ReactNode }>;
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
  ProjectsProvider: React.ComponentType<{ children?: React.ReactNode }>;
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
  RunCatalogProvider: React.ComponentType<{ children?: React.ReactNode }>;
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

interface CombinedInfraModules {
  readonly router: RouterModule;
  readonly state: StateModule;
  readonly api: ApiModule;
}

function isStateModule(value: unknown): value is StateModule {
  return (
    isRecord(value) &&
    typeof value.usePolling === 'function' &&
    typeof value.PollingProvider === 'function' &&
    typeof value.usePollingControl === 'function' &&
    typeof value.ProjectsProvider === 'function' &&
    typeof value.useProjects === 'function' &&
    typeof value.RunCatalogProvider === 'function' &&
    typeof value.useRunCatalog === 'function'
  );
}

function isCombinedInfraModules(value: unknown): value is CombinedInfraModules {
  return (
    isRecord(value) &&
    isRouterModule(value.router) &&
    isStateModule(value.state) &&
    isApiModule(value.api)
  );
}

async function loadStateModule(
  externals: ReadonlyMap<string, unknown>,
): Promise<StateModule> {
  return loadBundledModule({
    entryPoint: 'apps/web/src/state/index.ts',
    externals,
    stubAssets: false,
    sourceRoot: WEB_SRC_ROOT,
    isAllowedSourcePackage: (specifier) => externals.has(specifier),
    guard: isStateModule,
  });
}

async function loadCombinedInfraModules(
  externals: ReadonlyMap<string, unknown>,
): Promise<CombinedInfraModules> {
  const entryDir = mkdtempSync(join(tmpdir(), 'sofa-web-infra-entry-'));
  const entryFile = join(entryDir, 'combined.ts');
  const contents = [
    `export * as router from ${JSON.stringify(resolve('apps/web/src/router/index.ts'))};`,
    `export * as state from ${JSON.stringify(resolve('apps/web/src/state/index.ts'))};`,
    `export * as api from ${JSON.stringify(resolve('apps/web/src/api/index.ts'))};`,
  ].join('\n');
  writeFileSync(entryFile, contents, 'utf8');
  try {
    return await loadBundledModule({
      entryPoint: entryFile,
      externals,
      stubAssets: false,
      sourceRoot: WEB_SRC_ROOT,
      isAllowedSourcePackage: (specifier) => externals.has(specifier),
      guard: isCombinedInfraModules,
      errorMessage:
        'combined router/state/api module exports did not match expected shape',
    });
  } finally {
    rmSync(entryDir, { recursive: true, force: true });
  }
}

await test('L2 usePolling 支持串行调度、AbortController 取消、requestSeq 防乱序、hidden 暂停与静默 AbortError', async (t) => {
  const dom = mountReactDom(t, { url: 'http://127.0.0.1:4173/' });
  const { useState, useCallback } = getReactHooks(dom.externals);
  const state = await loadStateModule(createInfraExternals(dom.externals));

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
    const [key, setKey] = useState('k1');
    setKeyExternally = setKey;
    const fetcher = useCallback(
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
    return dom.createElement('div', null, result.data ?? 'empty');
  }

  dom.render(dom.createElement(Harness));
  assert.equal(signals.length, 1);
  assert.equal(signals[0]?.aborted, false);

  // 切换 fetcher (k1 -> k2)：旧请求应立即 abort，且旧响应即使非 AbortError 也会被 requestSeq 丢弃
  dom.act(() => {
    setKeyExternally?.('k2');
  });
  assert.equal(signals[0]?.aborted, true);
  assert.equal(signals.length, 2);

  await dom.act(async () => {
    resolvers[1]?.resolve('second-ok');
    await Promise.resolve();
  });
  // 模拟乱序晚到的第 1 次响应（绕过 AbortError 检验 requestSeq）
  await dom.act(async () => {
    resolvers[0]?.resolve('stale-first');
    await Promise.resolve();
  });
  assert.equal(latestRef.current?.data, 'second-ok');
  assert.equal(latestRef.current?.error, null);

  // 串行调度：等待超过 40ms 才应发出第 3 次请求
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  assert.equal(signals.length, 3);

  // document.hidden = true 时中止在途请求并暂停
  hidden = true;
  dom.act(() => {
    dom.document.dispatchEvent(new dom.window.Event('visibilitychange'));
  });
  assert.equal(signals[2]?.aborted, true);
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 70));
  });
  assert.equal(signals.length, 3);
  assert.equal(latestRef.current?.error, null);

  // 切回可见立即刷新
  hidden = false;
  dom.act(() => {
    dom.document.dispatchEvent(new dom.window.Event('visibilitychange'));
  });
  assert.equal(signals.length, 4);
  await dom.act(async () => {
    resolvers[3]?.resolve('resumed-ok');
    await Promise.resolve();
  });
  assert.equal(latestRef.current?.data, 'resumed-ok');
});

await test('L2 共享状态层：非法 URL 短路、客户端筛选不重拉、自适应轮询与 503 自动恢复', async (t) => {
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

  const dom = mountReactDom(t, { url: `${url}/?page=0` });
  const { router, state, api } = await loadCombinedInfraModules(
    createInfraExternals(dom.externals),
  );

  const pollingCtrlRef: {
    current: ReturnType<StateModule['usePollingControl']> | null;
  } = { current: null };
  const projectsCtxRef: {
    current: ReturnType<StateModule['useProjects']> | null;
  } = { current: null };
  const catalogCtxRef: {
    current: ReturnType<StateModule['useRunCatalog']> | null;
  } = { current: null };
  const routerCtrlRef: {
    current: ReturnType<RouterModule['useRouter']> | null;
  } = { current: null };

  function AppProbe() {
    routerCtrlRef.current = router.useRouter();
    pollingCtrlRef.current = state.usePollingControl();
    projectsCtxRef.current = state.useProjects();
    catalogCtxRef.current = state.useRunCatalog();
    return dom.createElement('div', null, 'probe');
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
          dom.createElement(AppProbe),
        ),
      ),
    ),
  );

  // 等待首轮请求完成
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

  // 1. 非法 URL (?page=0) 短路 /api/runs，不发请求
  assert.ok(
    requireCaptured(catalogCtxRef, 'catalogCtx').invalidQueryIssues.length > 0,
  );
  assert.equal(
    requestedPaths.filter((p) => p.startsWith('/api/runs')).length,
    0,
  );
  // /api/projects 应拿到 503 unavailable
  const initialProjectsError = requireCaptured(
    projectsCtxRef,
    'projectsCtx',
  ).error;
  assert.ok(api.isApiError(initialProjectsError));
  assert.equal(initialProjectsError.kind, 'unavailable');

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

  dom.act(() => {
    requireCaptured(routerCtrlRef, 'routerCtrl').push('/?page=1&pageSize=25');
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  dom.act(() => {
    requireCaptured(pollingCtrlRef, 'pollingCtrl').triggerRefresh();
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

  const liveCatalog = requireCaptured(catalogCtxRef, 'catalogCtx');
  const liveProjects = requireCaptured(projectsCtxRef, 'projectsCtx');
  const livePolling = requireCaptured(pollingCtrlRef, 'pollingCtrl');
  assert.deepEqual(liveCatalog.invalidQueryIssues, []);
  assert.equal(liveCatalog.error, null);
  assert.equal(liveCatalog.runsPage?.total, 1);
  assert.equal(liveProjects.error, null);
  assert.equal(liveProjects.explicitProjects.length, 1);
  assert.ok(liveProjects.findProject({ kind: 'explicit', id: 'Alpha' }));
  assert.equal(livePolling.status, 'live');
  assert.equal(livePolling.activeIntervalMs, 1500);

  // 3. 仅改变客户端快捷筛选 (?status=running&q=live) 不触发 /api/runs 重拉
  const runsFetchCountBeforeClientFilter = requestedPaths.filter((p) =>
    p.startsWith('/api/runs'),
  ).length;
  dom.act(() => {
    requireCaptured(routerCtrlRef, 'routerCtrl').push(
      '/?status=running&q=live',
    );
  });
  await dom.act(async () => {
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
  dom.act(() => {
    requireCaptured(pollingCtrlRef, 'pollingCtrl').triggerRefresh();
  });
  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
  const idlePolling = requireCaptured(pollingCtrlRef, 'pollingCtrl');
  assert.equal(idlePolling.status, 'idle');
  assert.equal(idlePolling.activeIntervalMs, 10_000);

  // 5. 手动暂停切为 paused
  dom.act(() => {
    requireCaptured(pollingCtrlRef, 'pollingCtrl').pause();
  });
  const pausedPolling = requireCaptured(pollingCtrlRef, 'pollingCtrl');
  assert.equal(pausedPolling.paused, true);
  assert.equal(pausedPolling.status, 'paused');
});

await test('L1 历史 reviewer 记录缺失 report 或 report 为 null 时仍可通过契约解析', async (t) => {
  const api = await loadApiModule();
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-legacy-reviewer-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const dbPath = join(root, 'history.db');
  const history = openHistory(dbPath);
  let attemptId: string;
  try {
    history.start({
      runId: 'run-legacy-review',
      executionId: 'exec-legacy-review',
      checkout: '/repo/legacy',
      project: 'Legacy',
      workflow: 'review',
      request: { version: 2, text: 'Review legacy run' },
      config: {},
      specification: null,
    });
    const stage = history.beginStage(
      'run-legacy-review',
      'exec-legacy-review',
      'reviewer',
      1,
    );
    attemptId = stage.attemptId;
    history.finishStage(stage, {
      status: 'completed',
      result: {
        role: 'reviewer',
        input: 'review changes',
        instructions: 'check standards and spec',
        settings: { model: 'gpt-5.4' },
        executable: 'codex',
        version: '1.0.0',
        threadId: 'th-legacy',
        actual: { model: 'gpt-5.4', modelProvider: 'openai' },
        turns: [{ reply: '{}', validationError: null }],
        usage: { total: { totalTokens: 42 } },
        result: {
          role: 'reviewer',
          summary: '存在规范与规格问题',
          approved: false,
          standards: {
            summary: '缺少空值保护',
            findings: [
              {
                finding: '未校验边界输入',
                evidence: ['src/foo.ts:12'],
                blocking: true,
              },
            ],
          },
          spec: {
            report: null,
            summary: '缺少重试提示',
            findings: [
              {
                finding: '失败状态未提示重试',
                evidence: ['issue #38'],
                blocking: false,
              },
            ],
          },
        },
        protection: { checked: true, violations: [] },
        error: null,
      },
    });
  } finally {
    history.close();
  }

  const baseUrl = await startTestServer(t, dbPath);
  withBaseFetch(t, baseUrl);

  const ac = new AbortController();
  const detail = await api.fetchAttemptDetail(
    {
      runId: api.parseRunId('run-legacy-review'),
      attemptId: api.parseAttemptId(attemptId),
    },
    ac.signal,
  );
  const parsedDetail = api.attemptDetailResponseSchema.parse(detail);
  const record = api.agentRecordSchema.parse(parsedDetail.attempt.result);

  assert.equal(record.role, 'reviewer');
  assert.equal(record.settings.model, 'gpt-5.4');
  assert.equal(record.actual?.model, 'gpt-5.4');
  assert.equal(record.actual?.modelProvider, 'openai');
  assert.ok(record.result && record.result.role === 'reviewer');
  assert.equal(record.result.summary, '存在规范与规格问题');
  assert.equal(record.result.approved, false);
  assert.equal(record.result.standards.report, '');
  assert.equal(record.result.standards.summary, '缺少空值保护');
  assert.deepEqual(record.result.standards.findings, [
    {
      finding: '未校验边界输入',
      evidence: ['src/foo.ts:12'],
      blocking: true,
    },
  ]);
  assert.equal(record.result.spec.report, '');
  assert.equal(record.result.spec.summary, '缺少重试提示');
  assert.deepEqual(record.result.spec.findings, [
    {
      finding: '失败状态未提示重试',
      evidence: ['issue #38'],
      blocking: false,
    },
  ]);
});

await test('L2 usePolling 全局暂停后支持单次手动刷新、保持暂停态并在卸载时中止在途请求', async (t) => {
  const dom = mountReactDom(t, { url: 'http://127.0.0.1:4173/' });
  const { useState, useCallback } = getReactHooks(dom.externals);
  const state = await loadStateModule(createInfraExternals(dom.externals));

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
  const pollingCtrlRef: {
    current: ReturnType<StateModule['usePollingControl']> | null;
  } = { current: null };
  let setMountedExternally: ((mounted: boolean) => void) | null = null;

  function PollerProbe() {
    const fetcher = useCallback((signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<string>((resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
        resolvers.push({ resolve, reject });
      });
    }, []);
    const result = state.usePolling({
      intervalMs: 40,
      fetcher,
    });
    latestRef.current = result;
    return dom.createElement('div', null, result.data ?? 'empty');
  }

  function Harness() {
    const [mounted, setMounted] = useState(true);
    setMountedExternally = setMounted;
    pollingCtrlRef.current = state.usePollingControl();
    return mounted ? dom.createElement(PollerProbe) : null;
  }

  dom.render(
    dom.createElement(state.PollingProvider, null, dom.createElement(Harness)),
  );

  // 首轮请求完成
  assert.equal(signals.length, 1);
  await dom.act(async () => {
    resolvers[0]?.resolve('initial');
    await Promise.resolve();
  });
  assert.equal(latestRef.current?.data, 'initial');

  // 切入全局暂停态本身不触发额外请求，且不再调度定时轮询
  dom.act(() => {
    requireCaptured(pollingCtrlRef, 'pollingCtrl').pause();
  });
  assert.equal(requireCaptured(pollingCtrlRef, 'pollingCtrl').paused, true);
  assert.equal(requireCaptured(pollingCtrlRef, 'pollingCtrl').status, 'paused');
  assert.equal(signals.length, 1);

  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 70));
  });
  assert.equal(signals.length, 1);

  // 暂停态触发顶栏全局立即刷新：发出一次请求，完成后不恢复定时轮询
  dom.act(() => {
    requireCaptured(pollingCtrlRef, 'pollingCtrl').triggerRefresh();
  });
  assert.equal(signals.length, 2);
  assert.equal(signals[1]?.aborted, false);
  await dom.act(async () => {
    resolvers[1]?.resolve('manual-global');
    await Promise.resolve();
  });
  assert.equal(latestRef.current?.data, 'manual-global');
  assert.equal(latestRef.current?.loading, false);
  assert.equal(requireCaptured(pollingCtrlRef, 'pollingCtrl').paused, true);
  assert.equal(requireCaptured(pollingCtrlRef, 'pollingCtrl').status, 'paused');

  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 70));
  });
  assert.equal(signals.length, 2);

  // 暂停态触发局部 refresh()：同样仅执行单次请求，完成后保持暂停
  dom.act(() => {
    latestRef.current?.refresh();
  });
  assert.equal(signals.length, 3);
  await dom.act(async () => {
    resolvers[2]?.resolve('manual-local');
    await Promise.resolve();
  });
  assert.equal(latestRef.current?.data, 'manual-local');

  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 70));
  });
  assert.equal(signals.length, 3);

  // 页面 hidden 时即使手动触发刷新也不发起请求；恢复可见后仍保持暂停态
  hidden = true;
  dom.act(() => {
    dom.document.dispatchEvent(new dom.window.Event('visibilitychange'));
  });
  dom.act(() => {
    requireCaptured(pollingCtrlRef, 'pollingCtrl').triggerRefresh();
  });
  assert.equal(signals.length, 3);

  hidden = false;
  dom.act(() => {
    dom.document.dispatchEvent(new dom.window.Event('visibilitychange'));
  });
  assert.equal(signals.length, 3);

  // 暂停态发起单次手动刷新后，在途阶段卸载组件仍中止请求
  dom.act(() => {
    requireCaptured(pollingCtrlRef, 'pollingCtrl').triggerRefresh();
  });
  assert.equal(signals.length, 4);
  assert.equal(signals[3]?.aborted, false);

  dom.act(() => {
    setMountedExternally?.(false);
  });
  assert.equal(signals[3]?.aborted, true);
});
