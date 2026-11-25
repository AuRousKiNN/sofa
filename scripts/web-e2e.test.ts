import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openHistory } from '../dist/modules/history/index.js';
import { serveHistory } from '../dist/modules/web/index.js';
import { mountWebApp } from './fixtures/web-app.ts';
import type { FetchInterceptor } from './fixtures/web-app.ts';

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
  readonly approved?: boolean;
  readonly model?: string;
  readonly error?: string | null;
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

await test('L5 装配边界：可测试根组件不含 CSS/字体副作用与 DOM 根挂载，特性域无横向导入', () => {
  const appSource = readFileSync(resolve('apps/web/src/app.tsx'), 'utf8');
  assert.doesNotMatch(appSource, /\.css['"]/);
  assert.doesNotMatch(appSource, /@fontsource/);
  assert.doesNotMatch(appSource, /createRoot/);

  const mainSource = readFileSync(resolve('apps/web/src/main.tsx'), 'utf8');
  assert.match(mainSource, /@fontsource-variable\/jetbrains-mono/);
  assert.match(mainSource, /\.\/styles\/theme\.css/);
  assert.match(mainSource, /createRoot/);

  const featureDirs = ['shell', 'run-index', 'run-detail', 'attempt-inspector'];
  for (const dir of featureDirs) {
    const dirPath = resolve('apps/web/src/features', dir);
    const siblings = featureDirs.filter((other) => other !== dir);
    const files = readdirSync(dirPath).filter(
      (name) => name.endsWith('.ts') || name.endsWith('.tsx'),
    );
    for (const file of files) {
      const content = readFileSync(join(dirPath, file), 'utf8');
      for (const sibling of siblings) {
        assert.doesNotMatch(
          content,
          new RegExp(`features/${sibling}|\\.\\./${sibling}`),
          `${dir}/${file} 不得横向导入 ${sibling}`,
        );
      }
    }
  }
});

await test('E2E 冒烟 1：运行列表渲染、服务端分页翻页、当前页客户端快捷筛选作用范围标注与分级空态', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-e2e-index-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');

  // 1) empty-db 空态
  openHistory(dbPath).close();
  const baseUrl = await startReadonlyWebServer(t, dbPath);

  const emptyApp = await mountWebApp(t, { url: baseUrl });
  await emptyApp.waitFor(() => emptyApp.text().includes('尚无运行记录'), {
    label: '等待 empty-db 空态提示',
  });
  assert.equal(emptyApp.uncaughtErrors.length, 0);
  await emptyApp.dispose();

  // 2) 写入 28 条跨工作流/状态/验收结果的历史运行
  const history = openHistory(dbPath);
  try {
    for (let i = 1; i <= 28; i += 1) {
      const runId = `run-page-${String(i).padStart(2, '0')}`;
      const execId = `exec-page-${i}`;
      const workflow = i % 3 === 0 ? 'scout' : 'build';
      const failed = i % 2 === 0 && workflow === 'build';
      history.start({
        runId,
        executionId: execId,
        checkout: '/repo/alpha',
        project: 'Alpha',
        workflow,
        request: { version: 2, text: `任务编号 ${i}` },
        config: {},
        specification: null,
      });
      if (workflow === 'build') {
        const stage = history.beginStage(runId, execId, 'acceptance', 0);
        const acceptance = failed ? 'failed' : 'passed';
        history.finishStage(
          stage,
          { status: 'completed', result: { acceptance } },
          acceptance,
        );
      } else {
        const stage = history.beginStage(runId, execId, 'scout', 0);
        history.finishStage(stage, {
          status: 'completed',
          result: makeAgentRecord({ role: 'scout', summary: `调查 ${i}` }),
        });
      }
      history.finish({
        runId,
        executionId: execId,
        status: i === 27 ? 'interrupted' : 'completed',
        result: { ok: !failed },
        error: failed ? `验收失败摘要 ${i}` : null,
        cleanupErrors: [],
      });
    }
  } finally {
    history.close();
  }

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

  // 默认 pageSize=25 渲染第 1 页（25 / 28 条）
  await app.waitFor(() => app.text().includes('本页 25 条 · 共 28 条'), {
    label: '等待运行列表首屏 25 条加载完成',
  });
  assert.match(app.text(), /第 1 \/ 2 页/);
  assert.match(app.text(), /任务编号/);

  // 切换每页 10 条并翻到第 2 页
  app.selectOption('每页条数', '10');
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
  app.selectOption('按实现验收筛选', 'failed');
  await app.waitFor(
    () =>
      app.currentPath().includes('acceptance=failed') &&
      app.text().includes('/ 10 条 · 共 28 条') &&
      app.text().includes('本页匹配'),
    { label: '等待客户端验收筛选生效与范围标注' },
  );
  assert.equal(runsApiCalls, callsBeforeClientFilter);

  // 关键词筛选无命中 -> empty-filter 分级空态，重置筛选后恢复
  app.fillInput('在当前页搜索运行', 'no-such-run-keyword');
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
  app.clickLink('返回第 1 页');
  await app.waitFor(() => app.text().includes('第 1 / 3 页'), {
    label: '等待返回第 1 页恢复数据',
  });

  // empty-scope 分级空态
  app.navigate('/?projectKind=explicit&project=MissingProject');
  await app.waitFor(() => app.text().includes('当前范围下暂无运行'), {
    label: '等待 empty-scope 空态',
  });
  app.clickLink('清除项目与工作区范围');
  await app.waitFor(() => app.text().includes('共 28 条'), {
    label: '等待清除范围后恢复全部运行',
  });

  assert.equal(app.uncaughtErrors.length, 0);
  await app.dispose();
});

await test('E2E 冒烟 2：直链 /runs/:id 与尝试直链、矩阵切换与 URL 同步、404 尝试兜底、503 缺库恢复与 400 短路', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-e2e-routes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'missing-at-start.db');
  const baseUrl = await startReadonlyWebServer(t, dbPath);

  // 1) 503 缺库提示 + 建库后重试恢复
  const app503 = await mountWebApp(t, { url: baseUrl });
  await app503.waitFor(
    () =>
      app503.text().includes('运行数据库尚未就绪') &&
      app503.text().includes('503'),
    { label: '等待 503 缺库诊断面板' },
  );

  // 创建数据库并写入多轮运行
  let builderRound0AttemptId: string;
  let reviewerRound0AttemptId: string;
  let reviewerRound1AttemptId: string;
  const runId = 'run-matrix-1';
  const history = openHistory(dbPath);
  try {
    history.start({
      runId,
      executionId: 'exec-1',
      checkout: '/repo/beta',
      project: 'Beta',
      workflow: 'build',
      request: { version: 2, text: '验证矩阵与路由联动' },
      config: {},
      specification: null,
    });
    const baseStage = history.beginStage(runId, 'exec-1', 'review-base', 0);
    history.finishStage(baseStage, {
      status: 'completed',
      result: { sha: 'abcdef1234567890abcdef1234567890abcdef12' },
    });

    const b0 = history.beginStage(runId, 'exec-1', 'builder', 0);
    builderRound0AttemptId = b0.attemptId;
    history.finishStage(b0, {
      status: 'completed',
      result: makeAgentRecord({ role: 'builder', summary: '第 0 轮实现' }),
    });

    const r0 = history.beginStage(runId, 'exec-1', 'reviewer', 0);
    reviewerRound0AttemptId = r0.attemptId;
    history.finishStage(r0, {
      status: 'completed',
      result: makeAgentRecord({
        role: 'reviewer',
        summary: '第 0 轮拒绝',
        approved: false,
      }),
    });

    const b1 = history.beginStage(runId, 'exec-1', 'builder', 1);
    history.finishStage(b1, {
      status: 'completed',
      result: makeAgentRecord({ role: 'builder', summary: '第 1 轮修复' }),
    });

    const r1 = history.beginStage(runId, 'exec-1', 'reviewer', 1);
    reviewerRound1AttemptId = r1.attemptId;
    history.finishStage(r1, {
      status: 'completed',
      result: makeAgentRecord({
        role: 'reviewer',
        summary: '第 1 轮通过',
        approved: true,
      }),
    });

    const acc = history.beginStage(runId, 'exec-1', 'acceptance', 1);
    history.finishStage(
      acc,
      { status: 'completed', result: { acceptance: 'passed' } },
      'passed',
    );
    history.finish({
      runId,
      executionId: 'exec-1',
      status: 'completed',
      result: { ok: true },
      error: null,
      cleanupErrors: [],
    });
  } finally {
    history.close();
  }

  app503.clickButton('立即重试');
  await app503.waitFor(() => app503.text().includes('验证矩阵与路由联动'), {
    label: '等待建库后重试恢复运行列表',
  });
  assert.equal(app503.uncaughtErrors.length, 0);
  await app503.dispose();

  // 2) 400 非法 URL 参数短路（不向 /api/runs 发起无效请求）
  let invalidRunApiCalls = 0;
  const app400 = await mountWebApp(t, {
    url: baseUrl,
    path: '/?page=0&unknown=1',
    fetchInterceptor: async (ctx) => {
      if (ctx.pathname === '/api/runs') invalidRunApiCalls += 1;
      return ctx.proceed();
    },
  });
  await app400.waitFor(
    () =>
      app400.text().includes('查询参数无效') && app400.text().includes('400'),
    { label: '等待 400 非法 URL 参数短路提示' },
  );
  assert.equal(invalidRunApiCalls, 0);
  app400.clickLink('重置为首页');
  await app400.waitFor(() => app400.text().includes('验证矩阵与路由联动'), {
    label: '等待重置非法查询后加载正常列表',
  });
  assert.equal(app400.uncaughtErrors.length, 0);
  await app400.dispose();

  // 3) 直链 /runs/:id 自动聚焦默认尝试并 replaceState 同步 URL，点击矩阵单元格切换并 pushState
  const detailApp = await mountWebApp(t, {
    url: baseUrl,
    path: `/runs/${runId}`,
  });
  await detailApp.waitFor(
    () =>
      detailApp.currentPath() ===
        `/runs/${runId}/attempts/${reviewerRound0AttemptId}` &&
      detailApp.text().includes('第 0 轮拒绝'),
    { label: '等待 /runs/:id 自动聚焦最近拒绝尝试并同步 URL' },
  );
  assert.match(detailApp.text(), /基准/);
  assert.match(detailApp.text(), /第 1 轮/);

  // 点击方案 B 矩阵中的第 0 轮 builder 单元格 -> pushState 同步 URL 并切换检验器
  detailApp.clickLink(/基准 Builder/);
  await detailApp.waitFor(
    () =>
      detailApp.currentPath() ===
        `/runs/${runId}/attempts/${builderRound0AttemptId}` &&
      detailApp.text().includes('第 0 轮实现'),
    { label: '等待矩阵切换至第 0 轮 builder 尝试' },
  );
  assert.equal(detailApp.uncaughtErrors.length, 0);
  await detailApp.dispose();

  // 4) 直链 /runs/:id/attempts/:attemptId 直接定位第 1 轮 reviewer
  const directAttemptApp = await mountWebApp(t, {
    url: baseUrl,
    path: `/runs/${runId}/attempts/${reviewerRound1AttemptId}`,
  });
  await directAttemptApp.waitFor(
    () => directAttemptApp.text().includes('第 1 轮通过'),
    { label: '等待直链尝试详情渲染' },
  );
  assert.equal(directAttemptApp.uncaughtErrors.length, 0);
  await directAttemptApp.dispose();

  // 5) 404 尝试缺失兜底：摘要头与矩阵保持可交互，仅检验器区显示 404 与回到默认尝试按钮
  const missingAttemptApp = await mountWebApp(t, {
    url: baseUrl,
    path: `/runs/${runId}/attempts/missing-attempt-id`,
  });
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
  await missingAttemptApp.dispose();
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

  let builderAttemptId: string;
  let qualityAttemptId: string;
  let reviewerAttemptId: string;

  const history = openHistory(dbPath);
  try {
    history.start({
      runId,
      executionId: 'exec-insp-1',
      checkout: '/repo/gamma',
      project: 'Gamma',
      workflow: 'build',
      request: { version: 2, text: '检验器全链路验证' },
      config: {},
      specification: null,
    });

    const baseStage = history.beginStage(
      runId,
      'exec-insp-1',
      'review-base',
      0,
    );
    history.finishStage(baseStage, {
      status: 'completed',
      result: { sha: 'deadbeef1234567890abcdef1234567890abcdef' },
    });

    // Builder：包含 attempt.error、execution.cleanupErrors、2 条事件（1 成功 1 失败）、无命令
    const bStage = history.beginStage(runId, 'exec-insp-1', 'builder', 0);
    builderAttemptId = bStage.attemptId;
    history.recordEvent(builderAttemptId, {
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
    history.recordEvent(builderAttemptId, {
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
    history.finishStage(bStage, {
      status: 'interrupted',
      result: makeAgentRecord({
        role: 'builder',
        summary: '被中断',
        error: 'Builder execution timed out',
      }),
      error: 'Builder execution timed out',
    });

    // Quality：包含 --version 探针命令 + 超过 2 MiB 的失败命令日志
    const qStage = history.beginStage(runId, 'exec-insp-1', 'quality', 0);
    qualityAttemptId = qStage.attemptId;
    history.startCommand({
      id: 'cmd-probe',
      attemptId: qualityAttemptId,
      ordinal: 0,
      name: 'node --version',
      command: 'node',
      args: ['--version'],
      cwd: '/repo/gamma',
      stdout: probeStdout,
      stderr: probeStderr,
    });
    history.finishCommand('cmd-probe', {
      status: 'exited',
      pid: 101,
      exitCode: 0,
      signal: null,
      error: null,
      cleanupErrors: [],
      outputComplete: true,
      exitObserved: true,
    });
    history.startCommand({
      id: 'cmd-check-fail',
      attemptId: qualityAttemptId,
      ordinal: 1,
      name: 'pnpm check',
      command: 'pnpm',
      args: ['run', 'check'],
      cwd: '/repo/gamma',
      stdout: bigStdout,
      stderr: bigStderr,
    });
    history.finishCommand('cmd-check-fail', {
      status: 'exited',
      pid: 102,
      exitCode: 1,
      signal: null,
      error: 'check failed',
      cleanupErrors: [],
      outputComplete: true,
      exitObserved: true,
    });
    history.finishStage(qStage, {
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

    const rStage = history.beginStage(runId, 'exec-insp-1', 'reviewer', 0);
    reviewerAttemptId = rStage.attemptId;
    history.finishStage(rStage, {
      status: 'completed',
      result: makeAgentRecord({
        role: 'reviewer',
        summary: '审查通过',
        approved: true,
      }),
    });

    history.finish({
      runId,
      executionId: 'exec-insp-1',
      status: 'interrupted',
      result: null,
      error: 'Execution interrupted',
      cleanupErrors: ['Failed to remove temp lock'],
    });
  } finally {
    history.close();
  }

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

  // 1) 固定摘要头含 reviewBase 与置顶错误横幅（attempt.error + execution.cleanupErrors）
  await app.waitFor(
    () =>
      app.text().includes('deadbee') &&
      app.text().includes('gpt-5.4') &&
      app.text().includes('Builder execution timed out') &&
      app.text().includes('Failed to remove temp lock'),
    { label: '等待固定摘要头与置顶错误横幅渲染' },
  );
  assert.equal(logApiCalls, 0, '进入非日志 Tab 前不应懒加载命令日志');

  // 2) 事件流 Tab 与仅失败筛选
  app.clickTab(/事件流/);
  await app.waitFor(
    () => app.text().includes('pwd') && app.text().includes('pnpm test'),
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
  await app.waitFor(() => app.text().includes('实际输入'), {
    label: '等待模型与提示词 Tab 渲染',
  });
  app.clickLink(/基准 Reviewer/);
  await app.waitFor(
    () =>
      app.currentPath().endsWith(reviewerAttemptId) &&
      app.text().includes('实际输入'),
    { label: '等待切换至 reviewer 时保持「模型与提示词」Tab 粘性' },
  );

  app.clickLink(/基准 质检/);
  await app.waitFor(
    () =>
      app.currentPath().endsWith(qualityAttemptId) &&
      app.text().includes('pnpm check'),
    { label: '等待切换至 quality 时回退至「产出与证据」Tab' },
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
    { label: '等待触发 2 MiB 批量加载上限守卫提示' },
  );

  app.clickButton('继续加载');
  await app.waitFor(
    () =>
      app.text().includes('FINAL_EOF_MARKER') &&
      app.text().includes('EOF · 已读至末尾'),
    { label: '等待手动继续加载直至 EOF' },
  );

  assert.equal(app.uncaughtErrors.length, 0);
  await app.dispose();
});

await test('E2E 冒烟 4：路由切换与组件卸载时中止在途请求且无未捕获异常', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-e2e-abort-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');
  const runId = 'run-abort-1';

  const history = openHistory(dbPath);
  try {
    history.start({
      runId,
      executionId: 'exec-abort-1',
      checkout: '/repo/delta',
      project: 'Delta',
      workflow: 'scout',
      request: { version: 2, text: '测试在途请求中止' },
      config: {},
      specification: null,
    });
    const stage = history.beginStage(runId, 'exec-abort-1', 'scout', 0);
    history.finishStage(stage, {
      status: 'completed',
      result: makeAgentRecord({ role: 'scout', summary: '完成' }),
    });
    history.finish({
      runId,
      executionId: 'exec-abort-1',
      status: 'completed',
      result: { ok: true },
      error: null,
      cleanupErrors: [],
    });
  } finally {
    history.close();
  }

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

  await appA.waitFor(() => appA.text().includes('测试在途请求中止'), {
    label: '等待首页列表加载完成',
  });
  appA.clickLink(/测试在途请求中止/);
  await appA.waitFor(() => holdSignalsA.length > 0, {
    label: '等待详情请求进入在途状态',
  });
  assert.equal(holdSignalsA[0]?.aborted, false);

  appA.clickLink('SOFA', { href: /^\/\??/ });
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
  await appA.dispose();

  // 场景 B：直链加载挂起详情请求后卸载根组件，验证在途请求中止且无未捕获异常
  const holdSignalsB: AbortSignal[] = [];
  const appB = await mountWebApp(t, {
    url: baseUrl,
    path: `/runs/${runId}`,
    fetchInterceptor: createHoldRunDetailInterceptor(holdSignalsB),
  });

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
  await appB.dispose();
});
