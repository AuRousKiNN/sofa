import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openDatabase } from '../storage/index.js';
import { createProcessScope } from './index.js';
import type { CommandOptions, ProcessScope } from './index.js';

function environment(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-processes-'));
  const database = openDatabase({
    scope: 'global',
    path: join(directory, 'global.db'),
  });
  const scopes: ProcessScope[] = [];
  t.after(async () => {
    for (const scope of scopes) await scope.close({ force: true });
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    database,
    directory,
    scope(runId = '运行一', graceMs = 100) {
      const options = { database, runId, graceMs, killWaitMs: 1000 };
      const scope = createProcessScope(options);
      scopes.push(scope);
      return scope;
    },
    command(
      source: string,
      extra: Partial<CommandOptions> = {},
    ): CommandOptions {
      return {
        file: process.execPath,
        args: ['-e', source],
        cwd: directory,
        ...extra,
      };
    },
  };
}

function outputReady() {
  let output = '';
  let resolve: () => void = () => {};
  const ready = new Promise<void>((done) => {
    resolve = done;
  });
  return {
    ready,
    consume(this: void, chunk: Buffer) {
      output += chunk.toString();
      if (output.includes('ready')) resolve();
    },
  };
}

const idle = "process.stdout.write('ready'); setInterval(() => {}, 1000)";

// 直接控制关闭与升级调用相遇，验证共用 Promise 及能力立即封闭。
await test('close 立即封闭执行能力，重复调用与等待中的强制升级共用结果', async (t) => {
  const env = environment(t);
  const scope = env.scope('运行一', 5000);
  const termReceived = join(env.directory, 'term-received');
  const stubborn = `process.on('SIGTERM', () => require('node:fs').writeFileSync(${JSON.stringify(termReceived)}, 'received')); ${idle}`;
  const ready = outputReady();
  const child = await scope.start(
    env.command(stubborn, { onStdout: ready.consume }),
  );
  await ready.ready;
  const closing = scope.close();
  await assert.rejects(scope.start(env.command(idle)), /已关闭/);
  await assert.rejects(child.write('结束后写入'), /已关闭/);
  const deadline = performance.now() + 2000;
  while (!existsSync(termReceived) && performance.now() < deadline)
    await delay(10);
  assert.ok(existsSync(termReceived), '子进程未在期限内确认收到 TERM');
  const began = performance.now();
  const forced = scope.close({ force: true });
  assert.equal(forced, closing);
  const result = await closing;
  assert.ok(performance.now() - began < 2000);
  assert.equal(result.childrenExited, true);
  assert.equal(result.results[0]?.status, 'exited');
});

// 在启动尚未返回句柄时关闭，端到端无法稳定卡住这个内存窗口。
await test('close 等待已发起但尚未登记的启动，不能漏掉该进程', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  const starting = scope.start(env.command(idle));
  const closing = scope.close({ force: true });
  const child = await starting;
  assert.equal((await closing).childrenExited, true);
  assert.equal((await child.wait()).status, 'exited');
});
