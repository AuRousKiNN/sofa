import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { sql } from 'drizzle-orm';
import { openDatabase } from '../src/modules/storage/index.js';
import {
  createProcessScope,
  listProcessRecords,
} from '../src/modules/processes/index.js';
import { executeCodexTurn } from '../src/modules/agents/index.js';
import type {
  CodexTurnOptions,
  CodexTurnResult,
} from '../src/modules/agents/index.js';
import { protocolProcessSource } from './fixtures/agents-protocol.js';

function environment(t: TestContext, scenario = 'success', graceMs = 50) {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-codex-'));
  const executablePath = join(directory, 'codex.mjs');
  writeFileSync(
    executablePath,
    `#!${process.execPath}\nconst scenario = ${JSON.stringify(scenario)};\n${protocolProcessSource}`,
    { mode: 0o755 },
  );
  const database = openDatabase({
    scope: 'global',
    path: join(directory, 'global.db'),
  });
  const scope = createProcessScope({
    database,
    runId: '协议运行',
    graceMs,
    killWaitMs: 300,
  });
  t.after(async () => {
    await scope.close({ force: true });
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const options: CodexTurnOptions = {
    executablePath,
    cwd: realpathSync(directory),
    model: 'test-model',
    effort: 'high',
    developerInstructions: '主角色指令',
    prompt: '执行测试',
    fastMode: false,
    outputSchema: {
      type: 'object',
      properties: { answer: { type: 'string' } },
    },
    sandbox: { type: 'readOnly', networkAccess: false },
    startupTimeoutMs: 2000,
    turnTimeoutMs: 2000,
    shutdownGraceMs: 80,
  };
  return {
    database,
    scope,
    directory,
    options,
    run: (extra: Partial<CodexTurnOptions> = {}) =>
      executeCodexTurn({ ...options, ...extra }, { processes: scope }),
  };
}
function requests(result: CodexTurnResult) {
  return result.events
    .filter((event) => event.method === 'fixture/clientRequest')
    .map((event) => event.params);
}
function causeIncludes(value: unknown, expected: unknown): boolean {
  return (
    value === expected ||
    (value instanceof Error && causeIncludes(value.cause, expected))
  );
}

await test('调用 Codex 主 turn 时携带配置并取得父输出、用量与退出证据', async (t) => {
  const env = environment(t);
  const result = await env.run();
  assert.equal(result.status, 'completed');
  assert.equal(result.terminalStatus, 'completed');
  assert.equal(result.error, null);
  assert.equal(result.text, '完整结果🛋️');
  assert.equal(result.threadId, 'thread-main');
  assert.equal(result.turnId, 'turn-main');
  assert.equal(
    result.runtime.executablePath,
    realpathSync(env.options.executablePath ?? ''),
  );
  assert.equal(result.runtime.version, '0.test');
  assert.equal(result.runtime.userAgent, 'codex/0.test (test)');
  assert.deepEqual(result.usage, {
    inputTokens: 12,
    cachedInputTokens: 5,
    outputTokens: 8,
    reasoningOutputTokens: 2,
    totalTokens: 20,
  });
  assert.equal(result.cumulativeUsage?.totalTokens, 200);
  assert.equal(result.modelContextWindow, 4000);
  assert.match(result.stdout, /失败前输出/);
  assert.match(result.stderr, /诊断信息/);
  assert.ok(result.events.some((event) => event.method === 'item/started'));
  assert.deepEqual(result.cleanupErrors, []);
  const sent = requests(result);
  function paramsFor(method: string): Record<string, unknown> {
    const matches = sent.filter(
      (row): row is Record<string, unknown> =>
        typeof row === 'object' &&
        row !== null &&
        'method' in row &&
        row.method === method,
    );
    assert.equal(matches.length, 1, `应恰好发送一次 ${method}`);
    const params = matches[0]?.params;
    assert.ok(typeof params === 'object' && params !== null);
    return params as Record<string, unknown>;
  }
  const initialize = paramsFor('initialize');
  assert.ok(
    typeof initialize.clientInfo === 'object' && initialize.clientInfo !== null,
  );
  assert.equal(
    'name' in initialize.clientInfo && initialize.clientInfo.name,
    'sofa',
  );
  assert.ok(
    typeof initialize.capabilities === 'object' &&
      initialize.capabilities !== null,
  );
  assert.equal(
    'experimentalApi' in initialize.capabilities &&
      initialize.capabilities.experimentalApi,
    true,
  );
  const thread = paramsFor('thread/start');
  assert.equal(thread.cwd, env.options.cwd);
  assert.equal(thread.model, 'test-model');
  assert.equal(thread.serviceTier, 'default');
  assert.equal(thread.approvalPolicy, 'on-request');
  assert.equal(thread.approvalsReviewer, 'auto_review');
  assert.equal(thread.sandbox, 'read-only');
  assert.equal(thread.developerInstructions, '主角色指令');
  assert.ok(typeof thread.config === 'object' && thread.config !== null);
  assert.equal(
    'model_reasoning_effort' in thread.config &&
      thread.config.model_reasoning_effort,
    'high',
  );
  assert.equal(
    'web_search' in thread.config && thread.config.web_search,
    'disabled',
  );
  assert.ok(
    'features' in thread.config &&
      typeof thread.config.features === 'object' &&
      thread.config.features !== null,
  );
  assert.equal(
    'fast_mode' in thread.config.features && thread.config.features.fast_mode,
    false,
  );
  assert.ok(
    'agents' in thread.config &&
      typeof thread.config.agents === 'object' &&
      thread.config.agents !== null,
  );
  assert.equal(
    'enabled' in thread.config.agents && thread.config.agents.enabled,
    false,
  );
  const turn = paramsFor('turn/start');
  assert.equal(turn.threadId, result.threadId);
  assert.deepEqual(turn.input, [{ type: 'text', text: '执行测试' }]);
  assert.equal(turn.cwd, env.options.cwd);
  assert.equal(turn.model, 'test-model');
  assert.equal(turn.effort, 'high');
  assert.equal(turn.serviceTier, 'default');
  assert.equal(turn.approvalPolicy, 'on-request');
  assert.equal(turn.approvalsReviewer, 'auto_review');
  assert.deepEqual(turn.sandboxPolicy, env.options.sandbox);
  assert.deepEqual(turn.outputSchema, env.options.outputSchema);
  const records = listProcessRecords(env.database, '协议运行');
  assert.ok(records.some((record) => record.kind === 'codex-app-server'));
  assert.ok(
    records
      .filter((record) => record.kind !== 'host')
      .every(
        (record) =>
          record.endedAt && record.hostProcessId === env.scope.host.id,
      ),
  );
  assert.ok(result.processes.every((result) => result.status === 'exited'));
  assert.equal((await env.scope.close()).childrenExited, true);
});

await test('协议续接与 workspaceWrite/Fast 配置显式透传', async (t) => {
  const env = environment(t);
  const sandbox = {
    type: 'workspaceWrite',
    networkAccess: false,
    writableRoots: [env.options.cwd],
    excludeTmpdirEnvVar: true,
    excludeSlashTmp: true,
  } as const;
  const result = await env.run({
    threadId: 'thread-main',
    fastMode: true,
    sandbox,
  });
  assert.equal(result.status, 'completed');
  assert.ok(
    requests(result).some((row) =>
      JSON.stringify(row).includes('thread/resume'),
    ),
  );
  assert.deepEqual(result.runtime.threadConfiguration?.sandbox, sandbox);
  assert.equal(result.runtime.threadConfiguration?.serviceTier, 'fast');
});
await test('宿主取消先发送 turn/interrupt，保留实际退出与原取消原因', async (t) => {
  const env = environment(t, 'hang');
  const controller = new AbortController();
  const cause = new Error('用户中断');
  const result = await env.run({
    signal: controller.signal,
    onEvent(event) {
      if (event.method === 'fixture/ready') controller.abort(cause);
    },
  });
  assert.equal(result.status, 'interrupted');
  assert.equal(result.error?.kind, 'interrupted');
  assert.equal(result.interruption?.reason, 'aborted');
  assert.equal(result.interruption?.response, 'acknowledged');
  assert.ok(causeIncludes(result.error?.cause, cause));
  assert.equal(result.terminalStatus, 'interrupted');
  assert.equal(result.processes.at(-1)?.status, 'exited');
});
await test('协议已完成与退出保存失败分别保留，不把数据库保存失败当作退出未知', async (t) => {
  const env = environment(t);
  env.database.db.run(
    sql`CREATE TRIGGER reject_codex_end BEFORE UPDATE ON processes WHEN OLD.kind = 'codex-app-server' BEGIN SELECT RAISE(ABORT, '退出记录保存失败'); END`,
  );
  const result = await env.run();
  assert.equal(result.status, 'completed');
  assert.equal(result.processes.at(-1)?.status, 'exited');
  assert.ok(result.cleanupErrors.length);
  assert.equal(
    listProcessRecords(env.database, '协议运行').find(
      (row) => row.kind === 'codex-app-server',
    )?.endedAt,
    null,
  );
});
await test('协议 completed 与进程退出未知可以同时存在，调用方仍须检查收尾', async (t) => {
  const env = environment(t, 'completed-identity');
  const result = await env.run();
  const child = listProcessRecords(env.database, '协议运行').find(
    (row) => row.kind === 'codex-app-server',
  );
  assert.ok(child);
  t.after(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* 已退出 */
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.terminalStatus, 'completed');
  assert.equal(result.processes.at(-1)?.status, 'unknown');
  assert.ok(result.cleanupErrors.length);
  process.kill(-child.pid, 'SIGKILL');
  await delay(50);
});

await test('运行时拒绝应用自动审核时不启动 turn', async (t) => {
  const result = await environment(t, 'reviewer-ignored').run();
  assert.equal(result.status, 'failed');
  assert.equal(result.error?.kind, 'protocol');
  assert.ok(
    !requests(result).some((row) => JSON.stringify(row).includes('turn/start')),
  );
});

await test('主 turn 失败保留输出、用量和原始错误', async (t) => {
  const result = await environment(t, 'failed').run();
  assert.equal(result.status, 'failed');
  assert.equal(result.terminalStatus, 'failed');
  assert.equal(result.error?.message, '模型调用失败');
  assert.equal(result.text, '完整结果🛋️');
  assert.equal(result.usage?.totalTokens, 20);
  assert.ok(result.processes.every((process) => process.status === 'exited'));
});

for (const [method, expected] of [
  [
    'item/commandExecution/requestApproval',
    { result: { decision: 'decline' } },
  ],
  [
    'item/permissions/requestApproval',
    { result: { permissions: {}, scope: 'turn' } },
  ],
  [
    'mcpServer/elicitation/request',
    { result: { action: 'cancel', content: null } },
  ],
  ['future/request', { error: { code: -32601 } }],
] as const) {
  await test(`运行时交互请求被明确拒绝：${method}`, async (t) => {
    const result = await environment(t, `server-${method}`).run();
    assert.equal(result.status, 'failed');
    const serverRequest = result.events.find(
      (event) => event.kind === 'server-request' && event.method === method,
    );
    assert.ok(serverRequest);
    const response = result.events.find(
      (event) => event.method === 'fixture/clientResponse',
    );
    assert.ok(response);
    const actual = response.params;
    assert.ok(typeof actual === 'object' && actual !== null);
    assert.equal('id' in actual && actual.id, serverRequest.id);
    if ('result' in expected)
      assert.deepEqual('result' in actual && actual.result, expected.result);
    else {
      assert.ok(
        'error' in actual &&
          typeof actual.error === 'object' &&
          actual.error !== null,
      );
      assert.equal('code' in actual.error && actual.error.code, -32601);
    }
  });
}

await test('协议流损坏时保留已知输出与用量并回收进程', async (t) => {
  const result = await environment(t, 'malformed').run();
  assert.equal(result.status, 'failed');
  assert.equal(result.error?.kind, 'protocol');
  assert.match(result.text, /失败前输出/);
  assert.equal(result.usage?.totalTokens, 20);
  assert.equal(result.processes.at(-1)?.status, 'exited');
});

for (const scenario of ['early-terminal', 'split']) {
  await test(`通知早于 turn 响应与 UTF-8 分片：${scenario}`, async (t) => {
    const result = await environment(t, scenario).run();
    assert.equal(result.status, 'completed');
    assert.equal(result.text, scenario === 'split' ? '分片结果🛋️' : '提前完成');
  });
}
await test('取消与完成相遇时保留已经观察到的完成；陈旧取消源不影响后续执行', async (t) => {
  const env = environment(t);
  const controller = new AbortController();
  const force = new AbortController();
  const result = await env.run({
    signal: controller.signal,
    forceSignal: force.signal,
    onEvent(event) {
      if (
        event.method === 'turn/completed' &&
        JSON.stringify(event.params).includes('thread-main') &&
        JSON.stringify(event.params).includes('turn-main')
      )
        controller.abort(new Error('完成相遇'));
    },
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.interruption, null);
  const next = await env.run({
    onEvent(event) {
      if (event.method === 'fixture/ready')
        force.abort(new Error('陈旧升级源'));
    },
  });
  assert.equal(next.status, 'completed');
  const actual = next.processes.at(-1);
  assert.ok(actual?.status === 'exited');
  assert.equal(actual.stopReason, null);
});
await test('thread 已创建但取消到达时不再启动新的 turn', async (t) => {
  const controller = new AbortController();
  const result = await environment(t).run({
    signal: controller.signal,
    onEvent(event) {
      if (event.method === 'fixture/threadReady')
        queueMicrotask(() => controller.abort(new Error('thread 后取消')));
    },
  });
  assert.equal(result.status, 'interrupted');
  assert.equal(result.turnId, null);
  assert.ok(
    !requests(result).some((row) => JSON.stringify(row).includes('turn/start')),
  );
  assert.ok(result.processes.every((row) => row.status === 'exited'));
});
