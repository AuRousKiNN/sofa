import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { openDatabase } from '../storage/index.js';
import {
  createProcessScope,
  confirmsScopeClosure,
  inspectProcess,
  listProcessRecords,
  ProcessOperationError,
} from './index.js';
import type { CommandOptions, ProcessScope } from './index.js';
import { createScope } from './scope.js';
import { processSystem, inspection } from './system.js';
import type { ProcessSystem } from './system.js';

function environment(t: TestContext, system?: ProcessSystem) {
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
      const scope = system
        ? createScope(options, system)
        : createProcessScope(options);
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
const stubborn = "process.on('SIGTERM', () => {}); " + idle;

await test('宿主身份、实际启动后登记、stdin/stdout/stderr 和非零退出', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  assert.equal(scope.host.pid, process.pid);
  assert.equal(
    inspectProcess({
      pid: scope.host.pid,
      startMarker: scope.host.startMarker ?? '',
      command: scope.host.command,
    }).status,
    'alive',
  );
  assert.equal(listProcessRecords(env.database, '运行一').length, 1);
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const child = await scope.start(
    env.command(
      `
    process.stdin.on('data', (chunk) => process.stdout.write(chunk));
    process.stdin.on('end', () => { process.stderr.write('诊断'); process.exitCode = 7; });
  `,
      {
        onStdout: (chunk) => stdout.push(chunk),
        onStderr: (chunk) => stderr.push(chunk),
      },
    ),
  );
  assert.equal(listProcessRecords(env.database, '运行一')[1]?.pid, child.pid);
  await child.write('中文输入');
  await child.endInput();
  const result = await child.wait();
  assert.equal(result.status, 'exited');
  if (result.status !== 'exited') assert.fail('缺少退出证据');
  assert.equal(result.exitCode, 7);
  assert.equal(result.signal, null);
  assert.equal(Buffer.concat(stdout).toString(), '中文输入');
  assert.equal(Buffer.concat(stderr).toString(), '诊断');
  assert.deepEqual(result.errors, []);
  assert.ok(listProcessRecords(env.database, '运行一')[1]?.endedAt);
  const closure = await scope.close();
  assert.equal(closure.childrenExited, true);
  assert.equal(confirmsScopeClosure(closure, scope.host), true);
  assert.equal(listProcessRecords(env.database, '运行一')[0]?.endedAt, null);
});

await test('短命进程与未订阅的大量输出均可等待，不发生管道阻塞', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  for (const source of [
    'process.exit(0)',
    'process.stdout.write(Buffer.alloc(1024 * 1024)); process.stderr.write(Buffer.alloc(1024 * 1024))',
  ]) {
    const child = await scope.start(env.command(source, { timeoutMs: 5000 }));
    const result = await child.wait();
    assert.equal(result.status, 'exited');
    if (result.status === 'exited') assert.equal(result.exitCode, 0);
    assert.equal(result.stopReason, null);
  }
});

await test('启动失败保留原始错误，不登记不存在的子进程', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  await assert.rejects(
    scope.start({ file: join(env.directory, '不存在'), cwd: env.directory }),
    (error: unknown) => {
      assert.ok(error instanceof ProcessOperationError);
      assert.equal(error.operation, 'start');
      assert.ok(error.cause instanceof Error);
      assert.equal(error.cleanup?.status, 'not-started');
      return true;
    },
  );
  assert.equal(listProcessRecords(env.database, '运行一').length, 1);
  assert.equal((await scope.close()).childrenExited, true);
});

await test('实际启动后登记失败仍终止本次子进程并保留起因和退出证明', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  env.database.db.run(
    sql`CREATE TRIGGER reject_child BEFORE INSERT ON processes WHEN NEW.kind <> 'host' BEGIN SELECT RAISE(ABORT, '登记失败'); END`,
  );
  let pid = 0;
  await assert.rejects(scope.start(env.command(idle)), (error: unknown) => {
    assert.ok(error instanceof ProcessOperationError);
    assert.equal(error.operation, 'register');
    assert.ok(error.cause instanceof Error);
    assert.match(String(error.cause.cause), /登记失败/);
    assert.equal(error.cleanup?.status, 'exited');
    pid = error.cleanup?.pid ?? 0;
    return true;
  });
  assert.ok(pid > 0);
  assert.throws(() => process.kill(pid, 0));
  assert.equal(listProcessRecords(env.database, '运行一').length, 1);
});

await test('超时先 TERM，忽略 TERM 时升级 KILL 并等待实际退出', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  const ready = outputReady();
  const child = await scope.start(
    env.command(stubborn, { timeoutMs: 700, onStdout: ready.consume }),
  );
  await ready.ready;
  const result = await child.wait();
  assert.equal(result.status, 'exited');
  assert.equal(result.stopReason, 'timeout');
  if (result.status === 'exited') assert.equal(result.signal, 'SIGKILL');
  assert.equal((await scope.close()).childrenExited, true);
});

await test('AbortSignal 触发受控退出并移除监听，启动前取消不启动进程', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  const controller = new AbortController();
  const ready = outputReady();
  const child = await scope.start(
    env.command(idle, { signal: controller.signal, onStdout: ready.consume }),
  );
  await ready.ready;
  controller.abort('取消本次命令');
  const result = await child.wait();
  assert.equal(result.status, 'exited');
  assert.equal(result.stopReason, 'aborted');
  await assert.rejects(
    scope.start(env.command(idle, { signal: controller.signal })),
    /启动前已请求取消/,
  );
  assert.equal(listProcessRecords(env.database, '运行一').length, 2);
});

await test('close 立即封闭执行能力，重复调用与等待中的强制升级共用结果', async (t) => {
  const env = environment(t);
  const scope = env.scope('运行一', 5000);
  const ready = outputReady();
  const child = await scope.start(
    env.command(stubborn, { onStdout: ready.consume }),
  );
  await ready.ready;
  const closing = scope.close();
  await assert.rejects(scope.start(env.command(idle)), /已关闭/);
  await assert.rejects(child.write('结束后写入'), /已关闭/);
  await delay(100);
  const began = performance.now();
  const forced = scope.close({ force: true });
  assert.equal(forced, closing);
  const result = await closing;
  assert.ok(performance.now() - began < 2000);
  assert.equal(result.childrenExited, true);
  assert.equal(result.results[0]?.status, 'exited');
});

await test('close 等待已发起但尚未登记的启动，不能漏掉该进程', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  const starting = scope.start(env.command(idle));
  const closing = scope.close({ force: true });
  const child = await starting;
  assert.equal((await closing).childrenExited, true);
  assert.equal((await child.wait()).status, 'exited');
});

await test('回调失败保留原始异常并完成进程收尾', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  const cause = new Error('日志消费者失败');
  const child = await scope.start(
    env.command(idle, {
      onStdout: () => {
        throw cause;
      },
    }),
  );
  const result = await child.wait();
  assert.equal(result.status, 'exited');
  assert.equal(result.stopReason, 'failure');
  assert.ok(result.errors.includes(cause));
});

await test('数据库 ended_at 不能替代实际退出，结束保存失败与退出证据分别保留', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  const ready = outputReady();
  const child = await scope.start(
    env.command(idle, { onStdout: ready.consume }),
  );
  await ready.ready;
  assert.ok(child.identity);
  env.database.db.run(
    sql`UPDATE processes SET ended_at = '伪造完成' WHERE id = ${child.recordId}`,
  );
  assert.equal(inspectProcess(child.identity).status, 'alive');
  const result = await child.terminate();
  assert.equal(result.status, 'exited');
  assert.ok(result.errors.some((error) => String(error).includes('归属不符')));
  assert.equal(
    listProcessRecords(env.database, '运行一')[1]?.endedAt,
    '伪造完成',
  );
});

await test('记录缺失不能代替 OS 退出证明，陈旧归属不能更新其他宿主记录', async (t) => {
  const env = environment(t);
  const first = env.scope();
  const second = env.scope();
  assert.notEqual(first.host.id, second.host.id);
  const ready = outputReady();
  const child = await first.start(
    env.command(idle, { onStdout: ready.consume }),
  );
  await ready.ready;
  assert.ok(child.identity);
  env.database.db.run(
    sql`UPDATE processes SET host_process_id = ${second.host.id} WHERE id = ${child.recordId}`,
  );
  assert.equal(inspectProcess(child.identity).status, 'alive');
  assert.deepEqual(listProcessRecords(env.database, '无此运行'), []);
  const result = await child.terminate({ force: true });
  assert.ok(result.errors.some((error) => String(error).includes('归属不符')));
  assert.equal(
    listProcessRecords(env.database, '运行一').find(
      (row) => row.id === child.recordId,
    )?.endedAt,
    null,
  );
});

await test('身份核查失败不发信号，不把缺少记录或请求终止当成退出', async (t) => {
  let inaccessible = false;
  const cause = new Error('OS 身份查询被拒绝');
  const signals: string[] = [];
  const env = environment(t, {
    snapshot: () => {
      if (inaccessible) throw cause;
      return processSystem.snapshot();
    },
    signal: (group, signal) => {
      signals.push(signal);
      processSystem.signal(group, signal);
    },
  });
  const scope = env.scope('运行一', 0);
  const ready = outputReady();
  const child = await scope.start(
    env.command(idle, { onStdout: ready.consume }),
  );
  await ready.ready;
  assert.ok(child.identity);
  t.after(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* 已退出 */
    }
  });
  inaccessible = true;
  const closure = await scope.close();
  assert.equal(closure.childrenExited, false);
  assert.equal(confirmsScopeClosure(closure, scope.host), false);
  assert.equal(closure.results[0]?.status, 'unknown');
  assert.deepEqual(signals, []);
  assert.equal(listProcessRecords(env.database, '运行一')[1]?.endedAt, null);
  assert.equal(inspectProcess(child.identity).status, 'alive');
  inaccessible = false;
  process.kill(-child.pid, 'SIGKILL');
  await delay(50);
});

await test('无法确认宿主身份时不创建执行范围或启动子进程', (t) => {
  const cause = new Error('身份不可读');
  const env = environment(t);
  assert.throws(
    () =>
      createScope(
        { database: env.database, runId: '运行一' },
        {
          snapshot: () => {
            throw cause;
          },
          signal: () => assert.fail('不应终止进程'),
        },
      ),
    (error: unknown) => {
      assert.ok(error instanceof ProcessOperationError);
      assert.equal(error.operation, 'host');
      assert.equal(error.cause, cause);
      return true;
    },
  );
  assert.deepEqual(listProcessRecords(env.database, '运行一'), []);
});

await test('身份变化区分 PID 复用与命令变化，不能终止命令身份不符的进程', async (t) => {
  let changed = false;
  const signals: string[] = [];
  const env = environment(t, {
    snapshot: () =>
      processSystem
        .snapshot()
        .map((row) =>
          row.pid !== process.pid && changed
            ? { ...row, command: row.command + ' 身份变化' }
            : row,
        ),
    signal: (group, signal) => {
      signals.push(signal);
      processSystem.signal(group, signal);
    },
  });
  const scope = env.scope('运行一', 0);
  const ready = outputReady();
  const child = await scope.start(
    env.command(idle, { onStdout: ready.consume }),
  );
  await ready.ready;
  assert.ok(child.identity);
  assert.deepEqual(
    inspection(child.identity, [
      {
        ...child.identity,
        group: child.pid,
        zombie: false,
        startMarker: '另一次启动',
      },
    ]),
    { status: 'exited', evidence: 'reused' },
  );
  changed = true;
  t.after(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* 已退出 */
    }
  });
  const result = await child.terminate();
  assert.equal(result.status, 'unknown');
  assert.deepEqual(signals, []);
  process.kill(-child.pid, 'SIGKILL');
  await delay(50);
});

await test('受管进程组包含实际后代，直接子进程退出后仍等待后代结束', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  const ready = outputReady();
  const child = await scope.start(
    env.command(
      `
    const { spawn } = require('node:child_process');
    const descendant = spawn(process.execPath, ['-e', ${JSON.stringify(stubborn)}], { stdio: 'ignore' });
    descendant.unref();
    process.stdout.write('ready');
    setTimeout(() => process.exit(0), 300);
  `,
      { onStdout: ready.consume },
    ),
  );
  await ready.ready;
  await delay(400);
  const records = listProcessRecords(env.database, '运行一');
  const descendant = records.find((record) => record.kind === 'descendant');
  assert.ok(descendant);
  assert.equal(descendant.hostProcessId, scope.host.id);
  assert.equal(descendant.endedAt, null);
  const result = await child.terminate({ force: true });
  assert.equal(result.status, 'exited');
  assert.ok(
    listProcessRecords(env.database, '运行一').find(
      (record) => record.id === descendant.id,
    )?.endedAt,
  );
});

await test('命令输入校验与配置错误发生在实际启动之前', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  for (const invalid of [
    env.command(idle, { cwd: '.' }),
    env.command(idle, { timeoutMs: 0 }),
    env.command(idle, { file: '' }),
    env.command(idle, { args: ['\0'] }),
  ])
    await assert.rejects(scope.start(invalid));
  assert.equal(listProcessRecords(env.database, '运行一').length, 1);
  assert.throws(() =>
    createProcessScope({ database: env.database, runId: '', graceMs: -1 }),
  );
  assert.throws(() => inspectProcess({ pid: 0, startMarker: '', command: '' }));
});

await test('实际启动后身份读取失败返回未知收尾，保留已启动 PID 与原始原因', async (t) => {
  let snapshots = 0;
  const cause = new Error('启动后身份读取失败');
  const env = environment(t, {
    snapshot: () => {
      snapshots += 1;
      if (snapshots > 1) throw cause;
      return processSystem.snapshot();
    },
    signal: () => assert.fail('身份不明时不应发出信号'),
  });
  const scope = env.scope('运行一', 0);
  let pid = 0;
  try {
    await assert.rejects(scope.start(env.command(idle)), (error: unknown) => {
      assert.ok(error instanceof ProcessOperationError);
      assert.equal(error.operation, 'identify');
      assert.equal(error.cause, cause);
      assert.equal(error.cleanup?.status, 'unknown');
      pid = error.cleanup?.pid ?? 0;
      return true;
    });
    assert.ok(pid > 0);
    assert.equal((await scope.close()).childrenExited, false);
    const record = listProcessRecords(env.database, '运行一')[1];
    assert.equal(record?.pid, pid);
    assert.equal(record?.startMarker, null);
    assert.equal(record?.endedAt, null);
  } finally {
    if (pid > 0) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        /* 已退出 */
      }
    }
    await delay(50);
  }
});

await test('终止信号被拒绝仍有界结束，不把请求成功或数据库标记当成实际退出', async (t) => {
  // 用可控采样时刻复现零宽限：先加再减 killWaitMs 会引入浮点误差。
  const signals: string[] = [];
  let sampledAt = 1.1;
  t.mock.method(performance, 'now', () => {
    const value = sampledAt;
    if (signals.length) sampledAt += 25;
    return value;
  });
  const cause = new Error('发送信号被拒绝');
  const env = environment(t, {
    snapshot: () => processSystem.snapshot(),
    signal: (_group, signal) => {
      signals.push(signal);
      throw cause;
    },
  });
  const scope = env.scope('运行一', 0);
  const ready = outputReady();
  const child = await scope.start(
    env.command(idle, { onStdout: ready.consume }),
  );
  await ready.ready;
  try {
    const closure = await scope.close();
    assert.equal(closure.childrenExited, false);
    assert.equal(closure.results[0]?.status, 'unknown');
    assert.ok(closure.results[0]?.errors.includes(cause));
    assert.deepEqual(signals, ['SIGKILL']);
    assert.equal(listProcessRecords(env.database, '运行一')[1]?.endedAt, null);
  } finally {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* 已退出 */
    }
    await delay(50);
  }
});
