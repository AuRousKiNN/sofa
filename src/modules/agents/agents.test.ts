import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { openDatabase } from '../storage/index.js';
import {
  createProcessScope,
  listProcessRecords,
  inspectProcess,
  ProcessOperationError,
} from '../processes/index.js';
import { executeCodexTurn } from './index.js';
import type { CodexTurnOptions, CodexTurnResult } from './index.js';
import { protocolProcessSource } from './fixture.test.js';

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

await test('握手、显式模型/指令/权限、请求关联、交错通知及父用量归属', async (t) => {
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
  assert.equal(sent.length, 5);
  assert.deepEqual(sent[0], {
    id: 0,
    method: 'initialize',
    params: {
      clientInfo: { name: 'sofa', title: 'SOFA', version: '0.0.0' },
      capabilities: { experimentalApi: true },
    },
  });
  assert.deepEqual(sent[3], {
    id: 2,
    method: 'thread/start',
    params: {
      serviceName: 'sofa',
      cwd: env.options.cwd,
      model: 'test-model',
      serviceTier: 'default',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      sandbox: 'read-only',
      developerInstructions: '主角色指令',
      config: {
        model_reasoning_effort: 'high',
        web_search: 'disabled',
        features: { fast_mode: false },
        agents: { enabled: false },
      },
    },
  });
  assert.deepEqual(sent[4], {
    id: 3,
    method: 'turn/start',
    params: {
      threadId: 'thread-main',
      input: [{ type: 'text', text: '执行测试' }],
      cwd: env.options.cwd,
      model: 'test-model',
      effort: 'high',
      serviceTier: 'default',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      sandboxPolicy: env.options.sandbox,
      outputSchema: env.options.outputSchema,
    },
  });
  const records = listProcessRecords(env.database, '协议运行');
  assert.equal(records.length, 3);
  assert.ok(
    records
      .slice(1)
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
for (const scenario of ['early-terminal', 'split']) {
  await test(`通知早于 turn 响应与 UTF-8 分片：${scenario}`, async (t) => {
    const result = await environment(t, scenario).run();
    assert.equal(result.status, 'completed');
    assert.equal(result.text, scenario === 'split' ? '分片结果🛋️' : '提前完成');
  });
}
for (const method of [
  'initialize',
  'model/list',
  'thread/start',
  'turn/start',
]) {
  await test(`必要协议能力拒绝不降级：${method}`, async (t) => {
    const result = await environment(t, `reject-${method}`).run();
    assert.equal(result.status, 'failed');
    assert.match(result.error?.message ?? '', /必要能力被拒绝/);
    assert.ok(result.processes.every((row) => row.status === 'exited'));
  });
}
for (const scenario of [
  'unsupported-model',
  'unsupported-effort',
  'model-ignored',
  'reviewer-ignored',
  'sandbox-ignored',
  'fast-ignored',
]) {
  await test(`模型/推理/权限/Fast 不支持或未生效明确失败：${scenario}`, async (t) => {
    const result = await environment(t, scenario).run({
      fastMode: scenario === 'fast-ignored',
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.kind, 'protocol');
    assert.ok(
      !requests(result).some((row) =>
        JSON.stringify(row).includes('turn/start'),
      ),
    );
  });
}
for (const scenario of [
  'failed',
  'interrupted',
  'process-exit',
  'malformed',
  'truncated',
  'bad-id',
  'invalid-usage',
  'rerouted',
]) {
  await test(`失败/流异常保留输出、事件和用量：${scenario}`, async (t) => {
    const result = await environment(t, scenario).run();
    assert.equal(
      result.status,
      scenario === 'interrupted' ? 'interrupted' : 'failed',
    );
    assert.match(result.text, /失败前输出|完整结果/);
    assert.equal(result.usage?.totalTokens, 20);
    assert.ok(result.events.length > 5);
    assert.match(result.stdout, /失败前输出/);
    if (scenario === 'failed')
      assert.equal(result.error?.message, '模型调用失败');
    if (scenario === 'process-exit') {
      assert.equal(result.processes.at(-1)?.status, 'exited');
      assert.equal(result.error?.kind, 'process');
    }
  });
}
for (const scenario of ['no-terminal', 'unknown-terminal']) {
  await test(`正常退出未取得可识别终态：${scenario}`, async (t) => {
    const result = await environment(t, scenario).run();
    assert.equal(result.status, 'outcome_unknown');
    assert.equal(result.terminalStatus, null);
    assert.equal(result.processes.at(-1)?.status, 'exited');
    assert.equal(result.usage?.totalTokens, 20);
  });
}
for (const scenario of [
  'hang',
  'ack-only',
  'stubborn',
  'interrupt-rejected',
  'no-turn-response',
]) {
  await test(`超时先中断协议并有界回收：${scenario}`, async (t) => {
    const result = await environment(t, scenario).run({ turnTimeoutMs: 200 });
    assert.equal(result.status, 'interrupted');
    assert.equal(result.error?.kind, 'timeout');
    assert.equal(
      result.interruption?.response,
      scenario === 'interrupt-rejected' ? 'failed' : 'acknowledged',
    );
    assert.equal(
      result.terminalStatus,
      ['hang', 'no-turn-response'].includes(scenario) ? 'interrupted' : null,
    );
    assert.equal(result.usage?.totalTokens, 20);
    assert.equal(result.processes.at(-1)?.status, 'exited');
    assert.ok(
      result.events.some(
        (event) =>
          event.method === 'fixture/clientRequest' &&
          JSON.stringify(event.params).includes('turn/interrupt'),
      ),
    );
    if (scenario === 'stubborn' || scenario === 'ack-only') {
      const processResult = result.processes.at(-1);
      assert.ok(processResult?.status === 'exited');
      assert.equal(processResult.signal, 'SIGKILL');
    }
  });
}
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
await test('第二次取消跳过长宽限升级 KILL，终态与退出仍分别表达', async (t) => {
  const env = environment(t, 'stubborn');
  const controller = new AbortController();
  const force = new AbortController();
  let upgrade: Promise<void> | undefined;
  const result = await env.run({
    signal: controller.signal,
    forceSignal: force.signal,
    shutdownGraceMs: 60_000,
    onEvent(event) {
      if (event.method === 'fixture/ready') {
        controller.abort(new Error('第一次取消'));
        upgrade = delay(100).then(() => force.abort(new Error('第二次取消')));
      }
    },
  });
  await upgrade;
  assert.equal(result.status, 'interrupted');
  assert.equal(result.terminalStatus, null);
  const processResult = result.processes.at(-1);
  assert.ok(processResult?.status === 'exited');
  assert.equal(processResult.signal, 'SIGKILL');
});
await test('启动前取消不启动进程，启动握手超时及提前退出明确失败', async (t) => {
  const controller = new AbortController();
  controller.abort(new Error('提前取消'));
  const env = environment(t);
  const cancelled = await env.run({ signal: controller.signal });
  assert.equal(cancelled.status, 'interrupted');
  assert.deepEqual(cancelled.processes, []);
  assert.equal(listProcessRecords(env.database, '协议运行').length, 1);
  for (const scenario of ['startup-hang', 'startup-exit', 'bad-version']) {
    const result = await environment(t, scenario).run({
      startupTimeoutMs: 500,
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.kind, 'runtime');
  }
});
await test('事件消费者异常保留原始 cause 与已收集事实', async (t) => {
  const cause = new Error('事件日志不可写');
  const result = await environment(t).run({
    onEvent(event) {
      if (event.method === 'fixture/ready') throw cause;
    },
  });
  assert.equal(result.status, 'failed');
  assert.ok(causeIncludes(result.error?.cause, cause));
  assert.equal(result.usage?.totalTokens, 20);
  assert.match(result.text, /失败前输出|完整结果/);
});
for (const method of [
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  'mcpServer/elicitation/request',
  'item/tool/requestUserInput',
  'future/request',
]) {
  await test(`服务端请求 ID 与客户端碰撞仍关联正确且拒绝未支持能力：${method}`, async (t) => {
    const result = await environment(t, `server-${method}`).run();
    assert.equal(result.status, 'failed');
    assert.ok(
      result.events.some(
        (event) => event.kind === 'server-request' && event.method === method,
      ),
    );
    assert.ok(
      result.events.some((event) => event.method === 'fixture/clientResponse'),
    );
    assert.equal(result.usage?.totalTokens, 20);
  });
}
await test('app-server 实际启动后登记失败沿真实进程身份收尾，原始与收尾证据保留', async (t) => {
  const env = environment(t);
  env.database.db.run(
    sql`CREATE TRIGGER reject_codex BEFORE INSERT ON processes WHEN NEW.kind = 'codex-app-server' BEGIN SELECT RAISE(ABORT, '协议进程登记失败'); END`,
  );
  const result = await env.run();
  assert.equal(result.status, 'failed');
  assert.ok(result.error?.cause instanceof ProcessOperationError);
  assert.equal(result.error.cause.operation, 'register');
  const cleanup = result.processes.at(-1);
  assert.ok(cleanup?.status === 'exited');
  assert.ok(cleanup.pid && cleanup.pid > 0);
  assert.equal(cleanup.recordId, null);
  assert.equal((await env.scope.close()).childrenExited, true);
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
await test('中断确认不能代替 OS 退出，命令身份变化保留未知与未结束记录', async (t) => {
  const env = environment(t, 'identity');
  const result = await env.run({ turnTimeoutMs: 200 });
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
  assert.equal(result.status, 'interrupted');
  assert.equal(result.interruption?.response, 'acknowledged');
  assert.equal(result.terminalStatus, null);
  assert.equal(result.processes.at(-1)?.status, 'unknown');
  assert.ok(result.cleanupErrors.length);
  assert.equal(child.endedAt, null);
  assert.equal((await env.scope.close()).childrenExited, false);
  // 测试单独清理未知现场，Adapter 没有据 PID 冒险发信号。
  process.kill(-child.pid, 'SIGKILL');
  await delay(50);
  assert.equal(
    inspectProcess({
      pid: child.pid,
      startMarker: child.startMarker ?? '',
      command: child.command,
    }).status,
    'exited',
  );
});
await test('输入误用与 Codex 缺失在业务启动前拒绝', async (t) => {
  const env = environment(t);
  for (const extra of [
    { cwd: '.' },
    { executablePath: 'codex' },
    { turnTimeoutMs: 0 },
    { prompt: '' },
    { shutdownGraceMs: -1 },
  ])
    await assert.rejects(env.run(extra));
  const missing = await env.run({
    executablePath: join(env.directory, 'missing'),
  });
  assert.equal(missing.status, 'failed');
  assert.match(missing.error?.message ?? '', /找不到/);
  assert.deepEqual(missing.processes, []);
  assert.equal(listProcessRecords(env.database, '协议运行').length, 1);
});

await test('超时中流抛错沿异常分支归 failed，保留超时中断事实', async (t) => {
  const result = await environment(t, 'timeout-stream-error').run({
    turnTimeoutMs: 200,
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.error?.kind, 'protocol');
  assert.equal(result.interruption?.reason, 'timeout');
  assert.equal(result.usage?.totalTokens, 20);
});

for (const scenario of ['catalog-pages', 'default-tier-null', 'final-frame']) {
  await test(`协议兼容边界：${scenario}`, async (t) => {
    const result = await environment(t, scenario).run();
    assert.equal(result.status, 'completed');
    assert.equal(result.cleanupErrors.length, 0);
  });
}
await test('事件消费者抛错前先收集用量，不丢弃当前事件事实', async (t) => {
  const cause = new Error('用量日志失败');
  const result = await environment(t).run({
    onEvent(event) {
      if (event.method === 'thread/tokenUsage/updated') throw cause;
    },
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.usage?.totalTokens, 20);
  assert.ok(causeIncludes(result.error?.cause, cause));
});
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
await test('实际 app-server 的同组后代仍由 processes 核查并回收', async (t) => {
  const env = environment(t, 'descendant');
  const result = await env.run();
  assert.equal(result.status, 'completed');
  assert.equal(result.processes.at(-1)?.status, 'exited');
  const descendants = listProcessRecords(env.database, '协议运行').filter(
    (row) => row.kind === 'descendant',
  );
  assert.ok(descendants.length);
  assert.ok(
    descendants.every(
      (row) => row.endedAt && row.hostProcessId === env.scope.host.id,
    ),
  );
  assert.equal((await env.scope.close()).childrenExited, true);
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
await test('可执行入口存在但 interpreter 缺失时保留 not-started 证据', async (t) => {
  const env = environment(t);
  const broken = join(env.directory, 'broken-codex');
  writeFileSync(broken, '#!/nonexistent/sofa-interpreter\n', { mode: 0o755 });
  const result = await env.run({ executablePath: broken });
  assert.equal(result.status, 'failed');
  assert.equal(result.processes.at(-1)?.status, 'not-started');
  assert.equal(listProcessRecords(env.database, '协议运行').length, 1);
});

for (const scenario of ['duplicate-response', 'catalog-loop']) {
  await test(`拒绝不可信关联或重复游标：${scenario}`, async (t) => {
    const result = await environment(t, scenario).run();
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.kind, 'protocol');
  });
}
await test('续接被拒绝或身份不一致时不创建替代 thread', async (t) => {
  const rejected = await environment(t, 'reject-thread/resume').run({
    threadId: 'thread-main',
  });
  assert.equal(rejected.status, 'failed');
  assert.match(rejected.error?.message ?? '', /必要能力被拒绝/);
  const mismatched = await environment(t).run({ threadId: 'other-thread' });
  assert.equal(mismatched.status, 'failed');
  assert.match(mismatched.error?.message ?? '', /不同 thread/);
  assert.ok(
    !requests(mismatched).some((row) =>
      JSON.stringify(row).includes('turn/start'),
    ),
  );
});
await test('握手阶段的宿主取消不发起 turn，保留未能协议中断的事实', async (t) => {
  const controller = new AbortController();
  const result = await environment(t, 'startup-hang').run({
    signal: controller.signal,
    onEvent(event) {
      if (event.method === 'fixture/clientRequest')
        controller.abort(new Error('握手中取消'));
    },
  });
  assert.equal(result.status, 'interrupted');
  assert.equal(result.interruption?.response, 'unavailable');
  assert.equal(result.turnId, null);
  assert.ok(result.processes.every((row) => row.status === 'exited'));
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

await test('版本探测阶段也响应第二次取消升级，不等待长 TERM 宽限', async (t) => {
  const env = environment(t, 'version-hang', 60_000);
  const controller = new AbortController();
  const force = new AbortController();
  const work = env.run({
    signal: controller.signal,
    forceSignal: force.signal,
  });
  try {
    const deadline = performance.now() + 3000;
    const marker = join(env.options.cwd, '.version-ready');
    while (!existsSync(marker) && performance.now() < deadline) await delay(10);
    assert.ok(existsSync(marker));
    controller.abort(new Error('版本探测中取消'));
    force.abort(new Error('升级取消'));
    const result = await work;
    assert.equal(result.status, 'interrupted');
    assert.equal(result.processes.length, 1);
    const actual = result.processes[0];
    assert.ok(actual?.status === 'exited');
    assert.equal(actual.signal, 'SIGKILL');
    assert.ok(
      !listProcessRecords(env.database, '协议运行').some(
        (row) => row.kind === 'codex-app-server',
      ),
    );
  } finally {
    controller.abort();
    force.abort();
    await work;
  }
});
