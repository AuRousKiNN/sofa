import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { listResourceOccupancies } from '../src/modules/coordination/index.js';
import {
  createProcessScope,
  inspectProcess,
} from '../src/modules/processes/index.js';
import { openDatabase } from '../src/modules/storage/index.js';
import {
  startRun,
  finishRun,
  getRun,
  listRunEvents,
} from '../src/modules/runs/index.js';
import { repositoryPath } from './probe-support.js';

function status(value: unknown): string {
  assert.ok(
    typeof value === 'object' &&
      value !== null &&
      'status' in value &&
      typeof value.status === 'string',
  );
  return value.status;
}

function worker(args: readonly string[]) {
  const child = fork(
    join(repositoryPath, 'tests/fixtures/runs-worker.ts'),
    [...args],
    { execArgv: ['--import', 'tsx'], silent: true },
  );
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const messages: unknown[] = [];
  let pending:
    { resolve(value: unknown): void; reject(cause: unknown): void } | undefined;
  let closed = false;
  child.on('message', (message: unknown) => {
    if (pending) {
      const waiter = pending;
      pending = undefined;
      waiter.resolve(message);
    } else messages.push(message);
  });
  const completed = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once('error', (cause) => pending?.reject(cause));
    child.once('close', (code, signal) => {
      closed = true;
      pending?.reject(
        new Error(`运行子进程提前退出（${code}, ${signal}）：${stderr}`),
      );
      resolve({ code, signal });
    });
  });
  const deadline = setTimeout(() => child.kill('SIGKILL'), 15_000);
  child.once('close', () => clearTimeout(deadline));
  function next(): Promise<unknown> {
    if (messages.length) return Promise.resolve(messages.shift());
    if (closed) return Promise.reject(new Error(`运行子进程已退出：${stderr}`));
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
    });
  }
  return {
    next,
    completed,
    start() {
      const result = next();
      child.send('start');
      return result;
    },
    async finish(expected = 'finished') {
      const result = next();
      child.send('finish');
      assert.equal(status(await result), expected);
      assert.deepEqual(await completed, { code: 0, signal: null }, stderr);
    },
    kill() {
      if (!closed) child.kill('SIGKILL');
    },
  };
}

function environment(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-run-workers-'));
  const path = join(directory, 'global.db');
  const database = openDatabase({ scope: 'global', path });
  const workers: ReturnType<typeof worker>[] = [];
  t.after(async () => {
    for (const child of workers) child.kill();
    await Promise.all(workers.map((child) => child.completed));
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    database,
    directory,
    worker(
      runId: string,
      mode = 'create',
      workspacePath = join(directory, 'tree'),
      access = 'read',
      projectId = '项目一',
    ) {
      const child = worker([
        path,
        runId,
        projectId,
        workspacePath,
        access,
        mode,
      ]);
      workers.push(child);
      return child;
    },
  };
}

async function startTogether(children: readonly ReturnType<typeof worker>[]) {
  for (const ready of await Promise.all(children.map((child) => child.next())))
    assert.equal(status(ready), 'ready');
  return Promise.all(children.map((child) => child.start()));
}

await test('真实多进程同时创建同 ID，只有一个运行与一整组占用提交', async (t) => {
  const env = environment(t);
  const children = [env.worker('竞争运行'), env.worker('竞争运行')];
  const results = await startTogether(children);
  assert.equal(
    results.filter((result) => status(result) === 'started').length,
    1,
  );
  assert.equal(
    results.filter((result) => status(result) === 'rejected').length,
    1,
  );
  const run = getRun(env.database, '竞争运行');
  assert.ok(run);
  assert.equal(run.status, 'running');
  const occupancies = listResourceOccupancies(env.database);
  assert.equal(occupancies.length, 2);
  assert.ok(
    occupancies.every((row) => row.hostProcessId === run.hostProcessId),
  );
  assert.equal(listRunEvents(env.database, run.runId).length, 1);
  for (const [index, child] of children.entries())
    await child.finish(
      status(results[index]) === 'started' ? 'finished' : 'skipped',
    );
  assert.equal(getRun(env.database, run.runId)?.status, 'success');
  assert.equal(listRunEvents(env.database, run.runId).length, 2);
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('真实多进程竞争复用同 ID，更新与全部占用只归本次获准宿主', async (t) => {
  const env = environment(t);
  const scope = createProcessScope({
    database: env.database,
    runId: '复用运行',
  });
  startRun(env.database, {
    host: scope.host,
    projectId: '项目一',
    workspacePath: join(env.directory, 'tree'),
    workflow: 'global:prompt',
    mode: 'create',
  });
  finishRun(env.database, {
    host: scope.host,
    closure: await scope.close(),
    outcome: { status: 'fail', reason: '先前失败' },
  });
  const events = listRunEvents(env.database, scope.host.runId);
  const children = [
    env.worker(scope.host.runId, 'reuse'),
    env.worker(scope.host.runId, 'reuse'),
  ];
  const results = await startTogether(children);
  assert.equal(
    results.filter((result) => status(result) === 'started').length,
    1,
  );
  const run = getRun(env.database, scope.host.runId);
  assert.ok(run && run.hostProcessId !== scope.host.id);
  assert.equal(run.status, 'running');
  assert.deepEqual(listRunEvents(env.database, run.runId).slice(0, 2), events);
  assert.ok(
    listResourceOccupancies(env.database).every(
      (row) => row.hostProcessId === run.hostProcessId,
    ),
  );
  for (const [index, child] of children.entries())
    await child.finish(
      status(results[index]) === 'started' ? 'finished' : 'skipped',
    );
  assert.deepEqual(
    listRunEvents(env.database, run.runId).map((event) => event.status),
    ['running', 'fail', 'running', 'success'],
  );
});

await test('两个真实只读宿主共享工作树，前次结束不释放后次占用或改写结果', async (t) => {
  const env = environment(t);
  const readers = [env.worker('读一'), env.worker('读二')];
  assert.ok(
    (await startTogether(readers)).every(
      (result) => status(result) === 'started',
    ),
  );
  await readers[0]?.finish();
  assert.equal(getRun(env.database, '读一')?.status, 'success');
  assert.equal(getRun(env.database, '读二')?.status, 'running');
  assert.equal(listResourceOccupancies(env.database).length, 2);
  const writer = env.worker(
    '写入',
    'create',
    join(env.directory, 'tree'),
    'write',
  );
  assert.equal(status((await startTogether([writer]))[0]), 'conflict');
  assert.equal(getRun(env.database, '写入'), undefined);
  await writer.finish('skipped');
  await readers[1]?.finish();
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('宿主硬退出保留 running 与占用，新启动不核查或清理遗留现场', async (t) => {
  const env = environment(t);
  const original = env.worker(
    '硬崩溃',
    'create',
    join(env.directory, 'tree'),
    'write',
  );
  assert.equal(status((await startTogether([original]))[0]), 'started');
  const before = {
    run: getRun(env.database, '硬崩溃'),
    events: listRunEvents(env.database, '硬崩溃'),
    occupancies: listResourceOccupancies(env.database),
  };
  original.kill();
  assert.equal((await original.completed).signal, 'SIGKILL');
  const reuse = env.worker('硬崩溃', 'reuse');
  assert.equal(status((await startTogether([reuse]))[0]), 'rejected');
  await reuse.finish('skipped');
  const blocked = env.worker('被阻止');
  assert.equal(status((await startTogether([blocked]))[0]), 'conflict');
  await blocked.finish('skipped');
  assert.deepEqual(
    {
      run: getRun(env.database, '硬崩溃'),
      events: listRunEvents(env.database, '硬崩溃'),
      occupancies: listResourceOccupancies(env.database),
    },
    before,
  );
  const available = env.worker(
    '其他树',
    'create',
    join(env.directory, 'other'),
    'write',
  );
  assert.equal(status((await startTogether([available]))[0]), 'started');
  await available.finish();
  assert.deepEqual(listResourceOccupancies(env.database), before.occupancies);
});

await test('真实子进程退出未知，伪造数据库结束时间也不能提交运行结果或释放占用', async (t) => {
  const env = environment(t);
  const scope = createProcessScope({
    database: env.database,
    runId: '退出未知',
    graceMs: 0,
    killWaitMs: 100,
  });
  startRun(env.database, {
    host: scope.host,
    projectId: '项目一',
    workspacePath: join(env.directory, 'tree'),
    workflow: 'global:quality',
    mode: 'create',
  });
  const before = {
    run: getRun(env.database, scope.host.runId),
    events: listRunEvents(env.database, scope.host.runId),
    occupancies: listResourceOccupancies(env.database),
  };
  let changed: () => void = () => {};
  const changedOutput = new Promise<void>((resolve) => {
    changed = resolve;
  });
  let pid = 0;
  try {
    const child = await scope.start({
      file: process.execPath,
      args: [
        '-e',
        "process.stdin.once('data', () => { process.title = 'sofa_run_changed_identity'; process.stdout.write('changed'); }); setInterval(() => {}, 1000)",
      ],
      cwd: env.directory,
      timeoutMs: 5000,
      onStdout: (chunk) => {
        if (chunk.toString().includes('changed')) changed();
      },
    });
    pid = child.pid;
    await child.write('change');
    await changedOutput;
    const closure = await scope.close();
    assert.equal(closure.childrenExited, false);
    env.database.db.run(
      sql`UPDATE processes SET ended_at = '假结束' WHERE host_process_id = ${scope.host.id}`,
    );
    assert.deepEqual(
      finishRun(env.database, {
        host: scope.host,
        closure,
        outcome: { status: 'fail', reason: '原始业务失败' },
      }),
      { status: 'retained', reason: 'exit-unconfirmed' },
    );
    assert.deepEqual(
      {
        run: getRun(env.database, scope.host.runId),
        events: listRunEvents(env.database, scope.host.runId),
        occupancies: listResourceOccupancies(env.database),
      },
      before,
    );
    assert.ok(child.identity);
    process.kill(-pid, 'SIGKILL');
    for (
      let attempt = 0;
      attempt < 20 && inspectProcess(child.identity).status !== 'exited';
      attempt++
    )
      await delay(25);
    assert.equal(inspectProcess(child.identity).status, 'exited');
    pid = 0;
  } finally {
    if (pid > 0) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        /* 已退出 */
      }
      await delay(50);
    }
    await scope.close({ force: true });
  }
});
