import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openHistory } from '../dist/modules/history/index.js';
import { serveHistory } from '../dist/modules/web/index.js';
import { bundleHeadlessModule, mountWebApp } from './fixtures/web-app.ts';
import type { FetchInterceptor } from './fixtures/web-app.ts';
import {
  evaluateBundledModule,
  isRecord,
} from './fixtures/web-test-harness.ts';

type HistoryStore = ReturnType<typeof openHistory>;

function withHistoryDatabase<T>(
  databasePath: string,
  populate: (history: HistoryStore) => T,
): T {
  const history = openHistory(databasePath);
  try {
    return populate(history);
  } finally {
    history.close();
  }
}

interface SeedRunOptions<T> {
  readonly runId: string;
  readonly executionId: string;
  readonly checkout: string;
  readonly project: string;
  readonly workflow: 'build' | 'scout';
  readonly requestText: string;
  readonly status?: 'completed' | 'interrupted' | undefined;
  readonly result?: Record<string, unknown> | null | undefined;
  readonly error?: string | null | undefined;
  readonly cleanupErrors?: string[] | undefined;
  readonly populateStages: (history: HistoryStore) => T;
}

function seedRun<T>(history: HistoryStore, options: SeedRunOptions<T>): T {
  history.start({
    runId: options.runId,
    executionId: options.executionId,
    checkout: options.checkout,
    project: options.project,
    workflow: options.workflow,
    request: { version: 2, text: options.requestText },
    config: {},
    specification: null,
  });
  const stageResult = options.populateStages(history);
  history.finish({
    runId: options.runId,
    executionId: options.executionId,
    status: options.status ?? 'completed',
    result: options.result !== undefined ? options.result : { ok: true },
    error: options.error ?? null,
    cleanupErrors: options.cleanupErrors ?? [],
  });
  return stageResult;
}

function seedRunList(options: {
  readonly databasePath: string;
  readonly count: number;
}): void {
  withHistoryDatabase(options.databasePath, (history) => {
    for (let runIndex = 1; runIndex <= options.count; runIndex += 1) {
      const runId = `run-page-${String(runIndex).padStart(2, '0')}`;
      const executionId = `exec-page-${runIndex}`;
      const workflow = runIndex % 3 === 0 ? 'scout' : 'build';
      const failed = runIndex % 2 === 0 && workflow === 'build';

      seedRun(history, {
        runId,
        executionId,
        checkout: '/repo/alpha',
        project: 'Alpha',
        workflow,
        requestText: `任务编号 ${runIndex}`,
        status: runIndex === 27 ? 'interrupted' : 'completed',
        result: { ok: !failed },
        error: failed ? `验收失败摘要 ${runIndex}` : null,
        populateStages: (store) => {
          if (workflow === 'build') {
            const acceptanceStage = store.beginStage(
              runId,
              executionId,
              'acceptance',
              0,
            );
            const acceptance = failed ? 'failed' : 'passed';
            store.finishStage(
              acceptanceStage,
              { status: 'completed', result: { acceptance } },
              acceptance,
            );
          } else {
            const scoutStage = store.beginStage(runId, executionId, 'scout', 0);
            store.finishStage(scoutStage, {
              status: 'completed',
              result: makeAgentRecord({
                role: 'scout',
                summary: `调查 ${runIndex}`,
              }),
            });
          }
        },
      });
    }
  });
}

async function startReadonlyWebServer(
  t: TestContext,
  databasePath: string,
): Promise<string> {
  const controller = new AbortController();
  let readyUrl = '';
  const running = serveHistory({
    databasePath,
    port: 0,
    signal: controller.signal,
    ready: (resolvedUrl) => {
      readyUrl = resolvedUrl;
    },
  });
  t.after(async () => {
    controller.abort();
    await running;
  });
  const deadline = Date.now() + 5000;
  while (!readyUrl && Date.now() < deadline) {
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 10));
  }
  assert.ok(readyUrl, 'Web 只读服务应在超时前就绪');
  return readyUrl;
}

function makeAgentRecord(options: {
  readonly role: 'builder' | 'reviewer' | 'scout';
  readonly summary: string;
  readonly approved?: boolean | undefined;
  readonly model?: string | undefined;
  readonly error?: string | null | undefined;
}) {
  const model = options.model ?? 'gpt-5.4';
  const result =
    options.role === 'reviewer'
      ? {
          role: 'reviewer',
          summary: options.summary,
          approved: options.approved ?? true,
          standards: {
            summary: options.approved === false ? '发现规范问题' : '规范通过',
            report: '## Standards 报告\n\n已核验类型与分层约束。',
            findings:
              options.approved === false
                ? [
                    {
                      finding: '存在阻塞问题',
                      evidence: ['apps/web/src/app.tsx:1'],
                      blocking: true,
                    },
                  ]
                : [],
          },
          spec: {
            summary: '规格通过',
            report: '## Spec 报告\n\n符合全部验收条件。',
            findings: [],
          },
        }
      : options.role === 'builder'
        ? {
            role: 'builder',
            commitMessage: 'feat: implement target',
            summary: options.summary,
            scopeExtensions: [],
            remainingIssues: [],
          }
        : {
            role: 'scout',
            summary: options.summary,
            findings: [],
          };

  return {
    role: options.role,
    input: '请实现并验证目标需求',
    instructions: '严格遵循仓库规范与 TDD 流程',
    settings: { model, provider: 'openai', reasoningEffort: 'high' },
    executable: 'codex',
    version: '1.0.0',
    threadId: 'thread-e2e',
    actual: {
      model,
      modelProvider: 'openai',
      reasoningEffort: 'high',
    },
    turns: [{ reply: 'done', validationError: null }],
    usage: {
      modelContextWindow: 200_000,
      last: {
        inputTokens: 10_000,
        cachedInputTokens: 2_000,
        outputTokens: 1_500,
        reasoningOutputTokens: 500,
        totalTokens: 12_000,
      },
      total: {
        inputTokens: 30_000,
        cachedInputTokens: 8_000,
        outputTokens: 4_000,
        reasoningOutputTokens: 1_000,
        totalTokens: 35_000,
      },
    },
    result: options.error ? null : result,
    protection: { checked: true, violations: [] },
    error: options.error ?? null,
  };
}

function isAssetModuleExports(
  value: unknown,
): value is { readonly resolvedLogo: string } {
  return isRecord(value) && typeof value.resolvedLogo === 'string';
}

await test('无头挂载夹具与根组件边界行为：样式/字体转空模块、图片转占位路径、拒绝未声明外部依赖，且 App 导入无 DOM 挂载副作用', async (t) => {
  const fixtureRoot = mkdtempSync(
    join(tmpdir(), 'sofa-web-headless-behavior-'),
  );
  t.after(() => rmSync(fixtureRoot, { recursive: true, force: true }));

  // 1) 样式、字体导入转为空模块，图片资源转为确定性占位路径
  const assetEntry = join(fixtureRoot, 'assets-entry.ts');
  writeFileSync(
    assetEntry,
    [
      "import './theme.css';",
      "import './mono.woff2';",
      "import '@fontsource-variable/jetbrains-mono';",
      "import logoUrl from './logo.png';",
      'export const resolvedLogo = logoUrl;',
    ].join('\n'),
  );
  const assetBundle = await bundleHeadlessModule({
    entryPoint: assetEntry,
    sourceRoot: fixtureRoot,
  });
  const assetExports = evaluateBundledModule({
    bundleText: assetBundle,
    resolveExternal: (specifier) => {
      assert.fail(`样式、字体与图片不应触发运行时 require: ${specifier}`);
    },
    guard: isAssetModuleExports,
    errorMessage: 'assets-entry 应导出字符串 resolvedLogo',
  });
  assert.deepEqual(assetExports, { resolvedLogo: '/__test_asset__/logo.png' });

  // 2) 未在白名单中登记的裸包依赖在打包阶段立即报错
  const undeclaredEntry = join(fixtureRoot, 'undeclared-entry.ts');
  writeFileSync(
    undeclaredEntry,
    "import missing from 'unregistered-third-party-pkg';\nexport const value = missing;\n",
  );
  await assert.rejects(
    bundleHeadlessModule({
      entryPoint: undeclaredEntry,
      sourceRoot: fixtureRoot,
    }),
    /未声明的测试外部依赖: unregistered-third-party-pkg/,
  );

  // 3) 真实根组件 App 在无头夹具下不依赖 CSS/字体加载器或 main.tsx 引导即可独立挂载渲染，且卸载后完整还原全局环境
  const originalWindow: unknown = Reflect.get(globalThis, 'window');
  const originalConsoleError = console.error;
  const headlessApp = await mountWebApp(t, {
    url: 'http://127.0.0.1:4173/',
    fetchInterceptor: (ctx) => {
      if (ctx.pathname === '/api/projects') {
        return Promise.resolve(
          new Response(JSON.stringify({ projects: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (ctx.pathname === '/api/runs') {
        return Promise.resolve(
          new Response(
            JSON.stringify({ page: 1, pageSize: 25, total: 0, runs: [] }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            error: { code: 'not_found', message: 'unexpected request' },
          }),
          {
            status: 404,
            headers: { 'content-type': 'application/json' },
          },
        ),
      );
    },
  });
  try {
    await headlessApp.waitFor(
      () =>
        headlessApp.text().includes('SOFA') &&
        headlessApp.text().includes('尚无运行记录'),
      { label: '等待无头挂载的 App 渲染壳层与空态' },
    );
    assert.equal(headlessApp.uncaughtErrors.length, 0);
  } finally {
    await headlessApp.dispose();
  }
  assert.equal(Reflect.get(globalThis, 'window'), originalWindow);
  assert.equal(console.error, originalConsoleError);
});

await test('E2E 冒烟 1：运行列表渲染、服务端分页翻页、当前页客户端快捷筛选作用范围标注与分级空态', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-e2e-index-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');

  // 1) empty-db 空态
  openHistory(dbPath).close();
  const baseUrl = await startReadonlyWebServer(t, dbPath);

  const emptyApp = await mountWebApp(t, { url: baseUrl });
  try {
    await emptyApp.waitFor(() => emptyApp.text().includes('尚无运行记录'), {
      label: '等待 empty-db 空态提示',
    });
    assert.equal(emptyApp.uncaughtErrors.length, 0);
  } finally {
    await emptyApp.dispose();
  }

  // 2) 写入 28 条跨工作流/状态/验收结果的历史运行
  seedRunList({ databasePath: dbPath, count: 28 });

  let runsApiCalls = 0;
  const app = await mountWebApp(t, {
    url: baseUrl,
    fetchInterceptor: async (ctx) => {
      if (ctx.pathname === '/api/runs') {
        runsApiCalls += 1;
      }
      return ctx.proceed();
    },
  });

  try {
    // 默认 pageSize=25 渲染第 1 页（25 / 28 条）
    await app.waitFor(() => app.text().includes('本页 25 条 · 共 28 条'), {
      label: '等待运行列表首屏 25 条加载完成',
    });
    assert.match(app.text(), /第 1 \/ 2 页/);
    assert.match(app.text(), /任务编号/);

    // 切换每页 10 条并翻到第 2 页
    app.selectOption({ label: '每页条数', value: '10' });
    await app.waitFor(
      () =>
        app.currentPath().includes('pageSize=10') &&
        app.text().includes('第 1 / 3 页'),
      { label: '等待每页 10 条生效' },
    );

    app.clickButton('下一页');
    await app.waitFor(
      () =>
        app.currentPath().includes('page=2') &&
        app.text().includes('第 2 / 3 页') &&
        app.text().includes('本页 10 条 · 共 28 条'),
      { label: '等待服务端翻页至第 2 页' },
    );

    // 客户端快捷筛选仅作用于当前页，不重拉服务端 /api/runs，且更新作用范围标注与 URL
    const callsBeforeClientFilter = runsApiCalls;
    app.selectOption({ label: '按实现验收筛选', value: 'failed' });
    await app.waitFor(
      () =>
        app.currentPath().includes('acceptance=failed') &&
        app.text().includes('/ 10 条 · 共 28 条') &&
        app.text().includes('本页匹配'),
      { label: '等待客户端验收筛选生效与范围标注' },
    );
    assert.equal(runsApiCalls, callsBeforeClientFilter);

    // 关键词筛选无命中 -> empty-filter 分级空态，重置筛选后恢复
    app.fillInput({
      label: '在当前页搜索运行',
      value: 'no-such-run-keyword',
    });
    await app.waitFor(() => app.text().includes('当前页筛选无匹配结果'), {
      label: '等待 empty-filter 空态',
    });
    app.clickButton('重置筛选');
    await app.waitFor(() => app.text().includes('本页 10 条 · 共 28 条'), {
      label: '等待重置筛选后恢复第 2 页列表',
    });

    // empty-page 分级空态
    app.navigate('/?page=99&pageSize=10');
    await app.waitFor(() => app.text().includes('当前页超出数据范围'), {
      label: '等待 empty-page 空态',
    });
    app.clickLink({ matcher: '返回第 1 页' });
    await app.waitFor(() => app.text().includes('第 1 / 3 页'), {
      label: '等待返回第 1 页恢复数据',
    });

    // empty-scope 分级空态
    app.navigate('/?projectKind=explicit&project=MissingProject');
    await app.waitFor(() => app.text().includes('当前范围下暂无运行'), {
      label: '等待 empty-scope 空态',
    });
    app.clickLink({ matcher: '清除项目与工作区范围' });
    await app.waitFor(() => app.text().includes('共 28 条'), {
      label: '等待清除范围后恢复全部运行',
    });

    assert.equal(app.uncaughtErrors.length, 0);
  } finally {
    await app.dispose();
  }
});

await test('E2E 冒烟 2：直链 /runs/:id 与尝试直链、矩阵切换与 URL 同步、404 尝试兜底、503 缺库恢复与 400 短路', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-e2e-routes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'missing-at-start.db');
  const baseUrl = await startReadonlyWebServer(t, dbPath);

  // 1) 503 缺库提示 + 建库后重试恢复
  const runId = 'run-matrix-1';
  let seededAttempts: {
    readonly builderRound0AttemptId: string;
    readonly reviewerRound0AttemptId: string;
    readonly reviewerRound1AttemptId: string;
  };

  const app503 = await mountWebApp(t, { url: baseUrl });
  try {
    await app503.waitFor(
      () =>
        app503.text().includes('运行数据库尚未就绪') &&
        app503.text().includes('503'),
      { label: '等待 503 缺库诊断面板' },
    );

    // 创建数据库并写入多轮运行
    seededAttempts = withHistoryDatabase(dbPath, (history) =>
      seedRun(history, {
        runId,
        executionId: 'exec-1',
        checkout: '/repo/beta',
        project: 'Beta',
        workflow: 'build',
        requestText: '验证矩阵与路由联动',
        populateStages: (store) => {
          const baseStage = store.beginStage(runId, 'exec-1', 'review-base', 0);
          store.finishStage(baseStage, {
            status: 'completed',
            result: { sha: 'abcdef1234567890abcdef1234567890abcdef12' },
          });

          const round0BuilderStage = store.beginStage(
            runId,
            'exec-1',
            'builder',
            0,
          );
          store.finishStage(round0BuilderStage, {
            status: 'completed',
            result: makeAgentRecord({
              role: 'builder',
              summary: '第 0 轮实现',
            }),
          });

          const round0ReviewerStage = store.beginStage(
            runId,
            'exec-1',
            'reviewer',
            0,
          );
          store.finishStage(round0ReviewerStage, {
            status: 'completed',
            result: makeAgentRecord({
              role: 'reviewer',
              summary: '第 0 轮拒绝',
              approved: false,
            }),
          });

          const round1BuilderStage = store.beginStage(
            runId,
            'exec-1',
            'builder',
            1,
          );
          store.finishStage(round1BuilderStage, {
            status: 'completed',
            result: makeAgentRecord({
              role: 'builder',
              summary: '第 1 轮修复',
            }),
          });

          const round1ReviewerStage = store.beginStage(
            runId,
            'exec-1',
            'reviewer',
            1,
          );
          store.finishStage(round1ReviewerStage, {
            status: 'completed',
            result: makeAgentRecord({
              role: 'reviewer',
              summary: '第 1 轮通过',
              approved: true,
            }),
          });

          const acceptanceStage = store.beginStage(
            runId,
            'exec-1',
            'acceptance',
            1,
          );
          store.finishStage(
            acceptanceStage,
            { status: 'completed', result: { acceptance: 'passed' } },
            'passed',
          );

          return {
            builderRound0AttemptId: round0BuilderStage.attemptId,
            reviewerRound0AttemptId: round0ReviewerStage.attemptId,
            reviewerRound1AttemptId: round1ReviewerStage.attemptId,
          };
        },
      }),
    );

    app503.clickButton('立即重试');
    await app503.waitFor(() => app503.text().includes('验证矩阵与路由联动'), {
      label: '等待建库后重试恢复运行列表',
    });
    assert.equal(app503.uncaughtErrors.length, 0);
  } finally {
    await app503.dispose();
  }

  const {
    builderRound0AttemptId,
    reviewerRound0AttemptId,
    reviewerRound1AttemptId,
  } = seededAttempts;

  // 2) 列表路由 400 非法 URL 参数短路（不向 /api/runs 发起无效请求）
  let invalidRunApiCalls = 0;
  const app400 = await mountWebApp(t, {
    url: baseUrl,
    path: '/?page=0&unknown=1',
    fetchInterceptor: async (ctx) => {
      if (ctx.pathname === '/api/runs') invalidRunApiCalls += 1;
      return ctx.proceed();
    },
  });
  try {
    await app400.waitFor(
      () =>
        app400.text().includes('查询参数无效') && app400.text().includes('400'),
      { label: '等待 400 非法 URL 参数短路提示' },
    );
    assert.equal(invalidRunApiCalls, 0);
    app400.clickLink({ matcher: '重置为首页' });
    await app400.waitFor(() => app400.text().includes('验证矩阵与路由联动'), {
      label: '等待重置非法查询后加载正常列表',
    });
    assert.equal(app400.uncaughtErrors.length, 0);
  } finally {
    await app400.dispose();
  }

  // 2b) 详情路由 /runs/:id?page=0&unknown=1 非法参数短路：不发送带非法参数的 /api/runs 请求，侧边目录展示拦截提示，详情加载完成后仍保留非法查询参数横幅与重置入口
  const detailCatalogSearches: string[] = [];
  const detailHold = Promise.withResolvers<void>();
  let detailRequestHeld = false;
  const detailInvalidQueryApp = await mountWebApp(t, {
    url: baseUrl,
    path: `/runs/${runId}?page=0&unknown=1`,
    fetchInterceptor: async (ctx) => {
      if (ctx.pathname === '/api/runs') {
        detailCatalogSearches.push(ctx.search);
      }
      if (ctx.pathname === `/api/runs/${runId}` && !detailRequestHeld) {
        detailRequestHeld = true;
        await detailHold.promise;
      }
      return ctx.proceed();
    },
  });
  try {
    await detailInvalidQueryApp.waitFor(() => detailRequestHeld, {
      label: '等待 /runs/:id?page=0&unknown=1 详情请求发出',
    });
    assert.equal(
      detailCatalogSearches.length,
      0,
      '非法查询参数下不得向 /api/runs 发起目录请求',
    );
    await detailInvalidQueryApp.waitFor(
      () =>
        detailInvalidQueryApp.text().includes('查询参数无效（400）') &&
        detailInvalidQueryApp
          .text()
          .includes('目录查询参数无效，已暂停加载列表'),
      { label: '等待详情路由主区与默认展开的侧边栏展示非法参数拦截提示' },
    );

    detailHold.resolve();
    await detailInvalidQueryApp.waitFor(
      () =>
        detailInvalidQueryApp.currentPath() ===
          `/runs/${runId}?page=0&unknown=1` &&
        detailInvalidQueryApp.text().includes('第 0 轮拒绝') &&
        detailInvalidQueryApp.text().includes('查询参数无效（400）') &&
        detailInvalidQueryApp.text().includes('重置为首页'),
      { label: '等待详情加载完成并保留非法查询参数横幅与重置入口' },
    );
    assert.equal(
      detailCatalogSearches.length,
      0,
      `非法查询参数下不得静默改写 URL 或向 /api/runs 发起请求，实际请求: ${detailCatalogSearches.join(', ')}`,
    );
    assert.equal(detailInvalidQueryApp.uncaughtErrors.length, 0);
  } finally {
    detailHold.resolve();
    await detailInvalidQueryApp.dispose();
  }

  // 2c) 尝试直链 /runs/:id/attempts/:attemptId?page=0&unknown=1：全程拦截 /api/runs，主区顶部可见非破坏性错误提示与“重置为首页”恢复入口，详情区仍正常渲染
  let attemptRouteCatalogCalls = 0;
  const attemptInvalidQueryApp = await mountWebApp(t, {
    url: baseUrl,
    path: `/runs/${runId}/attempts/${reviewerRound0AttemptId}?page=0&unknown=1`,
    fetchInterceptor: async (ctx) => {
      if (ctx.pathname === '/api/runs') attemptRouteCatalogCalls += 1;
      return ctx.proceed();
    },
  });
  try {
    await attemptInvalidQueryApp.waitFor(
      () =>
        attemptInvalidQueryApp.text().includes('第 0 轮拒绝') &&
        attemptInvalidQueryApp.text().includes('查询参数无效（400）') &&
        attemptInvalidQueryApp
          .text()
          .includes('目录查询参数无效，已暂停加载列表'),
      { label: '等待带非法查询参数的尝试直链渲染详情与主区错误提示条' },
    );
    assert.equal(attemptRouteCatalogCalls, 0);

    attemptInvalidQueryApp.clickLink({ matcher: '重置为首页' });
    await attemptInvalidQueryApp.waitFor(
      () =>
        attemptInvalidQueryApp.currentPath() === '/' &&
        attemptInvalidQueryApp.text().includes('验证矩阵与路由联动'),
      { label: '等待点击详情页重置为首页后恢复运行列表' },
    );
    assert.equal(attemptInvalidQueryApp.uncaughtErrors.length, 0);
  } finally {
    await attemptInvalidQueryApp.dispose();
  }

  // 3) 直链 /runs/:id 自动聚焦默认尝试并 replaceState 同步 URL，点击矩阵单元格切换并 pushState
  const detailApp = await mountWebApp(t, {
    url: baseUrl,
    path: `/runs/${runId}`,
  });
  try {
    await detailApp.waitFor(
      () =>
        detailApp.currentPath() ===
          `/runs/${runId}/attempts/${reviewerRound0AttemptId}` &&
        detailApp.text().includes('第 0 轮拒绝'),
      { label: '等待 /runs/:id 自动聚焦最近拒绝尝试并同步 URL' },
    );
    assert.match(detailApp.text(), /基准/);
    assert.match(detailApp.text(), /第 1 轮/);

    // 桌面端目录栏默认展开，可一键收起与展开；窄屏抽屉开关位于顶栏并可打开/关闭抽屉
    assert.ok(detailApp.text().includes('返回首页'));
    detailApp.clickButton('收起运行目录');
    await detailApp.waitFor(() => detailApp.text().includes('展开运行目录'), {
      label: '等待桌面端收起运行目录',
    });
    detailApp.clickButton('展开运行目录');
    await detailApp.waitFor(() => !detailApp.text().includes('展开运行目录'), {
      label: '等待桌面端重新展开运行目录',
    });
    detailApp.clickButton('打开运行目录');
    await detailApp.waitFor(() => detailApp.text().includes('返回首页'), {
      label: '等待顶栏开关打开窄屏目录抽屉',
    });
    detailApp.clickButton('关闭运行目录');

    // 点击方案 B 矩阵中的第 0 轮 builder 单元格 -> pushState 同步 URL 并切换检验器
    detailApp.clickLink({ matcher: /基准 Builder/ });
    await detailApp.waitFor(
      () =>
        detailApp.currentPath() ===
          `/runs/${runId}/attempts/${builderRound0AttemptId}` &&
        detailApp.text().includes('第 0 轮实现'),
      { label: '等待矩阵切换至第 0 轮 builder 尝试' },
    );
    assert.equal(detailApp.uncaughtErrors.length, 0);
  } finally {
    await detailApp.dispose();
  }

  // 4) 直链 /runs/:id/attempts/:attemptId 直接定位第 1 轮 reviewer
  const directAttemptApp = await mountWebApp(t, {
    url: baseUrl,
    path: `/runs/${runId}/attempts/${reviewerRound1AttemptId}`,
  });
  try {
    await directAttemptApp.waitFor(
      () => directAttemptApp.text().includes('第 1 轮通过'),
      { label: '等待直链尝试详情渲染' },
    );
    assert.equal(directAttemptApp.uncaughtErrors.length, 0);
  } finally {
    await directAttemptApp.dispose();
  }

  // 5) 404 尝试缺失兜底：摘要头与矩阵保持可交互，仅检验器区显示 404 与回到默认尝试按钮
  const missingAttemptApp = await mountWebApp(t, {
    url: baseUrl,
    path: `/runs/${runId}/attempts/missing-attempt-id`,
  });
  try {
    await missingAttemptApp.waitFor(
      () =>
        missingAttemptApp.text().includes('阶段尝试不存在') &&
        missingAttemptApp.text().includes('404') &&
        missingAttemptApp.text().includes('验证矩阵与路由联动'),
      { label: '等待 404 尝试缺失兜底面板' },
    );
    missingAttemptApp.clickButton('回到默认尝试');
    await missingAttemptApp.waitFor(
      () =>
        missingAttemptApp.currentPath() ===
          `/runs/${runId}/attempts/${reviewerRound0AttemptId}` &&
        missingAttemptApp.text().includes('第 0 轮拒绝'),
      { label: '等待从 404 兜底回到默认尝试' },
    );

    assert.equal(missingAttemptApp.uncaughtErrors.length, 0);
  } finally {
    await missingAttemptApp.dispose();
  }
});

await test('E2E 冒烟 3：检验器固定摘要头与置顶错误横幅、Tab 粘性与回退、事件失败筛选、64 KiB 懒加载与 2 MiB 上限', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-e2e-inspector-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');

  const runId = 'run-inspector-1';
  const runLogDir = join(root, 'runs', runId);
  mkdirSync(runLogDir, { recursive: true });

  const probeStdout = join(runLogDir, 'probe.stdout.log');
  const probeStderr = join(runLogDir, 'probe.stderr.log');
  writeFileSync(probeStdout, 'v24.0.0\n');
  writeFileSync(probeStderr, '');

  const bigStdout = join(runLogDir, 'check.stdout.log');
  const bigStderr = join(runLogDir, 'check.stderr.log');
  // 构造略大于 2 MiB 的日志（2 MiB + 90 KiB），验证 64 KiB 首块 -> 2 MiB 批量上限守卫 -> 手动续读至 EOF
  const chunkLine = `${'LOG_LINE_'.padEnd(63, 'x')}\n`; // 64 bytes per line
  const twoMibLines = Math.floor((2 * 1024 * 1024) / chunkLine.length);
  const extraLines = Math.floor((90 * 1024) / chunkLine.length);
  writeFileSync(
    bigStdout,
    `FIRST_CHUNK_MARKER\n${chunkLine.repeat(twoMibLines + extraLines)}FINAL_EOF_MARKER\n`,
  );
  writeFileSync(bigStderr, 'stderr failure details\n');

  const { builderAttemptId, qualityAttemptId, reviewerAttemptId } =
    withHistoryDatabase(dbPath, (history) =>
      seedRun(history, {
        runId,
        executionId: 'exec-insp-1',
        checkout: '/repo/gamma',
        project: 'Gamma',
        workflow: 'build',
        requestText: '检验器全链路验证',
        status: 'interrupted',
        result: null,
        error: 'Execution interrupted',
        cleanupErrors: ['Failed to remove temp lock'],
        populateStages: (store) => {
          const baseStage = store.beginStage(
            runId,
            'exec-insp-1',
            'review-base',
            0,
          );
          store.finishStage(baseStage, {
            status: 'completed',
            result: { sha: 'deadbeef1234567890abcdef1234567890abcdef' },
          });

          // Builder：包含 attempt.error、execution.cleanupErrors、2 条事件（1 成功 1 失败）、无命令
          const builderStage = store.beginStage(
            runId,
            'exec-insp-1',
            'builder',
            0,
          );
          store.recordEvent(builderStage.attemptId, {
            identity: 'ev-ok',
            kind: 'tool',
            visible: true,
            data: {
              kind: 'tool',
              phase: 'completed',
              threadId: 'th-1',
              turnId: 'turn-1',
              itemId: 'item-ok',
              name: 'commandExecution',
              status: 'completed',
              observedAt: '2026-11-24T10:00:02.000Z',
              startedAt: '2026-11-24T10:00:01.000Z',
              completedAt: '2026-11-24T10:00:02.000Z',
              inputSummary: 'pwd',
              resultSummary: '/repo/gamma',
              details: { exitCode: 0 },
            },
          });
          store.recordEvent(builderStage.attemptId, {
            identity: 'ev-fail',
            kind: 'tool',
            visible: true,
            data: {
              kind: 'tool',
              phase: 'completed',
              threadId: 'th-1',
              turnId: 'turn-1',
              itemId: 'item-fail',
              name: 'commandExecution',
              status: 'failed',
              observedAt: '2026-11-24T10:00:05.000Z',
              startedAt: '2026-11-24T10:00:03.000Z',
              completedAt: '2026-11-24T10:00:05.000Z',
              inputSummary: 'pnpm test',
              resultSummary: 'assertion failed',
              details: { exitCode: 2 },
            },
          });
          store.finishStage(builderStage, {
            status: 'interrupted',
            result: makeAgentRecord({
              role: 'builder',
              summary: '被中断',
              error: 'Builder execution timed out',
            }),
            error: 'Builder execution timed out',
          });

          // Quality：包含 --version 探针命令 + 超过 2 MiB 的失败命令日志
          const qualityStage = store.beginStage(
            runId,
            'exec-insp-1',
            'quality',
            0,
          );
          store.startCommand({
            id: 'cmd-probe',
            attemptId: qualityStage.attemptId,
            ordinal: 0,
            name: 'node --version',
            command: 'node',
            args: ['--version'],
            cwd: '/repo/gamma',
            stdout: probeStdout,
            stderr: probeStderr,
          });
          store.finishCommand('cmd-probe', {
            status: 'exited',
            pid: 101,
            exitCode: 0,
            signal: null,
            error: null,
            cleanupErrors: [],
            outputComplete: true,
            exitObserved: true,
          });
          store.startCommand({
            id: 'cmd-check-fail',
            attemptId: qualityStage.attemptId,
            ordinal: 1,
            name: 'pnpm check',
            command: 'pnpm',
            args: ['run', 'check'],
            cwd: '/repo/gamma',
            stdout: bigStdout,
            stderr: bigStderr,
          });
          store.finishCommand('cmd-check-fail', {
            status: 'exited',
            pid: 102,
            exitCode: 1,
            signal: null,
            error: 'check failed',
            cleanupErrors: [],
            outputComplete: true,
            exitObserved: true,
          });
          store.finishStage(qualityStage, {
            status: 'completed',
            result: {
              passed: false,
              checks: [
                {
                  name: 'pnpm check',
                  passed: false,
                  result: {
                    status: 'exited',
                    pid: 102,
                    exitCode: 1,
                    signal: null,
                    error: 'check failed',
                    cleanupErrors: [],
                    outputComplete: true,
                    exitObserved: true,
                  },
                },
              ],
            },
          });

          const reviewerStage = store.beginStage(
            runId,
            'exec-insp-1',
            'reviewer',
            0,
          );
          store.finishStage(reviewerStage, {
            status: 'completed',
            result: makeAgentRecord({
              role: 'reviewer',
              summary: '审查通过',
              approved: true,
            }),
          });

          return {
            builderAttemptId: builderStage.attemptId,
            qualityAttemptId: qualityStage.attemptId,
            reviewerAttemptId: reviewerStage.attemptId,
          };
        },
      }),
    );

  const baseUrl = await startReadonlyWebServer(t, dbPath);
  let logApiCalls = 0;
  const app = await mountWebApp(t, {
    url: baseUrl,
    path: `/runs/${runId}/attempts/${builderAttemptId}`,
    fetchInterceptor: async (ctx) => {
      if (ctx.pathname.endsWith('/logs')) {
        logApiCalls += 1;
      }
      return ctx.proceed();
    },
  });

  try {
    // 1) 固定摘要头含 reviewBase 与置顶错误横幅（attempt.error + execution.cleanupErrors）
    await app.waitFor(
      () =>
        app.text().includes('deadbee') &&
        app.text().includes('gpt-5.4') &&
        app.text().includes('Builder execution timed out') &&
        app.text().includes('Failed to remove temp lock'),
      { label: '等待固定摘要头与置顶错误横幅渲染' },
    );
    assert.equal(app.activeTabLabel(), '产出与证据');
    assert.equal(logApiCalls, 0, '进入非日志 Tab 前不应懒加载命令日志');

    // 2) 事件流 Tab 与仅失败筛选
    app.clickTab(/事件流/);
    await app.waitFor(
      () =>
        app.activeTabLabel() === '事件流' &&
        app.text().includes('pwd') &&
        app.text().includes('pnpm test'),
      { label: '等待事件流列表渲染' },
    );
    app.clickButton(/仅失败/);
    await app.waitFor(
      () => !app.text().includes('pwd') && app.text().includes('pnpm test'),
      { label: '等待仅失败筛选隐藏成功事件' },
    );
    app.clickButton('跳至首个失败');
    await app.waitFor(() => app.text().includes('assertion failed'), {
      label: '等待跳至首个失败并展开详情',
    });

    // 3) Tab 粘性与不支持回退：
    // 停留在「模型与提示词」切到 reviewer（支持 -> 保持粘性），再切到 quality（不支持 -> 回退「产出与证据」）
    app.clickTab('模型与提示词');
    await app.waitFor(
      () =>
        app.activeTabLabel() === '模型与提示词' &&
        app.text().includes('实际输入'),
      { label: '等待模型与提示词 Tab 渲染' },
    );
    app.clickLink({ matcher: /基准 Reviewer/ });
    await app.waitFor(
      () =>
        app.currentPath().endsWith(reviewerAttemptId) &&
        app.activeTabLabel() === '模型与提示词' &&
        app.text().includes('实际输入'),
      { label: '等待切换至 reviewer 时保持「模型与提示词」Tab 粘性' },
    );

    app.clickLink({ matcher: /基准 质检/ });
    await app.waitFor(
      () =>
        app.currentPath().endsWith(qualityAttemptId) &&
        app.activeTabLabel() === '产出与证据' &&
        app.text().includes('pnpm check'),
      { label: '等待切换至 quality 时回退至「产出与证据」Tab' },
    );
    assert.equal(
      app.activeTabLabel(),
      '产出与证据',
      '切换至不支持模型 Tab 的 quality 阶段后，激活 Tab 必须回退为「产出与证据」',
    );
    assert.equal(
      logApiCalls,
      0,
      '切至 quality 未进入命令日志 Tab 前仍不应请求 /logs',
    );

    // 4) 进入「命令日志」Tab：跳探针默认选中失败命令 + 64 KiB 首块懒加载 + 2 MiB 上限提示 + 手动续读至 EOF
    app.clickTab(/命令日志/);
    await app.waitFor(
      () =>
        app.activeTabLabel() === '命令日志' &&
        logApiCalls > 0 &&
        app.text().includes('FIRST_CHUNK_MARKER') &&
        app.text().includes('64.0 KiB (65536 B)') &&
        app.text().includes('仍有后续内容') &&
        app.text().includes('切换至 stderr'),
      { label: '等待命令日志首块 64 KiB 懒加载与失败命令选中' },
    );

    app.clickButton('加载至末尾');
    await app.waitFor(
      () =>
        app.text().includes('单次批量加载已达 2 MiB 上限') &&
        app.text().includes('继续加载'),
      {
        // 2 MiB 批量读取包含 32 次 HTTP 往返，使用独立于普通 UI 更新的等待预算。
        label: '等待触发 2 MiB 批量加载上限守卫提示',
        timeoutMs: 30_000,
      },
    );

    app.clickButton('继续加载');
    await app.waitFor(
      () =>
        app.text().includes('FINAL_EOF_MARKER') &&
        app.text().includes('EOF · 已读至末尾'),
      { label: '等待手动继续加载直至 EOF' },
    );

    assert.equal(app.uncaughtErrors.length, 0);
  } finally {
    await app.dispose();
  }
});

await test('E2E 冒烟 4：路由切换与组件卸载时中止在途请求且无未捕获异常', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-e2e-abort-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');
  const runId = 'run-abort-1';

  withHistoryDatabase(dbPath, (history) => {
    seedRun(history, {
      runId,
      executionId: 'exec-abort-1',
      checkout: '/repo/delta',
      project: 'Delta',
      workflow: 'scout',
      requestText: '测试在途请求中止',
      populateStages: (store) => {
        const scoutStage = store.beginStage(runId, 'exec-abort-1', 'scout', 0);
        store.finishStage(scoutStage, {
          status: 'completed',
          result: makeAgentRecord({ role: 'scout', summary: '完成' }),
        });
      },
    });
  });

  const baseUrl = await startReadonlyWebServer(t, dbPath);

  const createHoldRunDetailInterceptor = (
    capturedSignals: AbortSignal[],
  ): FetchInterceptor => {
    return (ctx) => {
      if (ctx.pathname === `/api/runs/${runId}`) {
        const signal = ctx.init?.signal;
        assert.ok(signal, '详情请求必须透传 AbortSignal');
        capturedSignals.push(signal);
        return new Promise<Response>((_resolve, reject) => {
          if (signal.aborted) {
            reject(new DOMException('请求已取消', 'AbortError'));
            return;
          }
          signal.addEventListener(
            'abort',
            () => {
              reject(new DOMException('请求已取消', 'AbortError'));
            },
            { once: true },
          );
        });
      }
      return ctx.proceed();
    };
  };

  // 场景 A：从列表点击进入详情挂起 /api/runs/:id，立即点击品牌返回首页，验证在途请求被中止
  const holdSignalsA: AbortSignal[] = [];
  const appA = await mountWebApp(t, {
    url: baseUrl,
    fetchInterceptor: createHoldRunDetailInterceptor(holdSignalsA),
  });
  try {
    await appA.waitFor(() => appA.text().includes('测试在途请求中止'), {
      label: '等待首页列表加载完成',
    });
    appA.clickLink({ matcher: /测试在途请求中止/ });
    await appA.waitFor(() => holdSignalsA.length > 0, {
      label: '等待详情请求进入在途状态',
    });
    assert.equal(holdSignalsA[0]?.aborted, false);

    appA.clickLink({ matcher: 'SOFA', href: /^\/\??/ });
    await appA.waitFor(
      () =>
        appA.currentPath() === '/' && appA.text().includes('测试在途请求中止'),
      { label: '等待路由切换回首页' },
    );
    assert.equal(
      holdSignalsA[0]?.aborted,
      true,
      '路由切换后原详情请求必须已中止',
    );
    assert.equal(appA.uncaughtErrors.length, 0);
  } finally {
    await appA.dispose();
  }

  // 场景 B：直链加载挂起详情请求后卸载根组件，验证在途请求中止且无未捕获异常
  const holdSignalsB: AbortSignal[] = [];
  const appB = await mountWebApp(t, {
    url: baseUrl,
    path: `/runs/${runId}`,
    fetchInterceptor: createHoldRunDetailInterceptor(holdSignalsB),
  });
  try {
    await appB.waitFor(() => holdSignalsB.length > 0, {
      label: '等待直链详情请求进入在途状态',
    });
    assert.equal(holdSignalsB[0]?.aborted, false);

    appB.unmount();
    assert.equal(
      holdSignalsB[0]?.aborted,
      true,
      '组件卸载后在途请求必须立即中止',
    );
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 20));
    assert.equal(appB.uncaughtErrors.length, 0);
  } finally {
    await appB.dispose();
  }
});
