import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import {
  createProcessScope,
  inspectProcess,
} from '../src/modules/processes/index.js';
import { openDatabase } from '../src/modules/storage/index.js';
import {
  acquireResources,
  releaseResources,
  listResourceOccupancies,
} from '../src/modules/coordination/index.js';
import { repositoryPath } from './probe-support.js';

function environment(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-coordination-workers-'));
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
      access: 'read' | 'write',
      projectId = '项目一',
      paths = [join(directory, 'tree')],
    ) {
      const child = worker(path, runId, projectId, access, paths);
      workers.push(child);
      return child;
    },
  };
}

function worker(
  path: string,
  runId: string,
  projectId: string,
  access: string,
  paths: readonly string[],
) {
  const child = fork(
    join(repositoryPath, 'tests/fixtures/coordination-worker.ts'),
    [path, runId, projectId, access, ...paths],
    {
      execArgv: ['--import', 'tsx'],
      silent: true,
    },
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
    child.once('error', (cause) => {
      pending?.reject(cause);
    });
    child.once('close', (code, signal) => {
      closed = true;
      pending?.reject(
        new Error(`协调子进程提前退出（${code}, ${signal}）：${stderr}`),
      );
      resolve({ code, signal });
    });
  });
  const deadline = setTimeout(() => {
    child.kill('SIGKILL');
  }, 15_000);
  child.once('close', () => clearTimeout(deadline));
  function next(): Promise<unknown> {
    if (messages.length) return Promise.resolve(messages.shift());
    if (closed) return Promise.reject(new Error(`协调子进程已退出：${stderr}`));
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
    });
  }
  return {
    completed,
    next,
    async start() {
      const result = next();
      child.send('start');
      return result;
    },
    async finish(expected: 'released' | 'retained' = 'released') {
      const result = next();
      child.send('finish');
      const message = await result;
      assert.equal(status(message), expected);
      assert.deepEqual(await completed, { code: 0, signal: null }, stderr);
      return message;
    },
    kill() {
      if (!closed) child.kill('SIGKILL');
    },
  };
}

function status(value: unknown): string {
  assert.ok(
    typeof value === 'object' &&
      value !== null &&
      'status' in value &&
      typeof value.status === 'string',
  );
  return value.status;
}

async function startTogether(
  children: readonly ReturnType<typeof worker>[],
): Promise<readonly unknown[]> {
  const readiness = await Promise.all(children.map((child) => child.next()));
  for (const ready of readiness) assert.equal(status(ready), 'ready');
  // 所有真实宿主先就绪，再同时申请；无论结果如何都由测试收尾等待实际退出。
  return Promise.all(children.map((child) => child.start()));
}

for (const accesses of [
  ['read', 'read'],
  ['read', 'write'],
  ['write', 'read'],
  ['write', 'write'],
] as const) {
  await test(`两个真实进程同树 ${accesses.join('/')} 竞争`, async (t) => {
    const env = environment(t);
    const children = accesses.map((access, index) =>
      env.worker(`运行${index}`, access),
    );
    const results = await startTogether(children);
    const acquired = results.filter(
      (result) => status(result) === 'acquired',
    ).length;
    assert.equal(
      acquired,
      accesses.every((access) => access === 'read') ? 2 : 1,
    );
    assert.equal(listResourceOccupancies(env.database).length, acquired * 2);
    await Promise.all(children.map((child) => child.finish()));
    assert.deepEqual(listResourceOccupancies(env.database), []);
  });
}

await test('真实多进程同 ID 跨树、跨项目竞争只允许一个宿主', async (t) => {
  const env = environment(t);
  const children = [
    env.worker('相同ID', 'read'),
    env.worker('相同ID', 'read', '项目二', [join(env.directory, 'other')]),
    env.worker('相同ID', 'write', '项目一', [join(env.directory, 'third')]),
  ];
  const results = await startTogether(children);
  assert.equal(
    results.filter((result) => status(result) === 'acquired').length,
    1,
  );
  assert.equal(listResourceOccupancies(env.database).length, 2);
  // 冲突宿主没有占用，不能以自己的关闭证明释放获准宿主的占用。
  for (const [index, child] of children.entries()) {
    if (status(results[index]) === 'conflict') {
      await child.finish('retained');
      assert.equal(listResourceOccupancies(env.database).length, 2);
    }
  }
  for (const [index, child] of children.entries())
    if (status(results[index]) === 'acquired') await child.finish();
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('不同工作树可同时写入同一 ticket，不登记跨树 ticket 占用', async (t) => {
  const env = environment(t);
  const children = [
    env.worker('login_query_一次', 'write'),
    env.worker('login_query_另一次', 'write', '项目一', [
      join(env.directory, 'other'),
    ]),
    env.worker('另一项目', 'write', '项目二', [
      join(env.directory, 'another-project'),
    ]),
  ];
  const results = await startTogether(children);
  assert.ok(results.every((result) => status(result) === 'acquired'));
  assert.equal(listResourceOccupancies(env.database).length, 6);
  await Promise.all(children.map((child) => child.finish()));
});

await test('真实多进程以相反顺序申请多个资源，全部占用只归一个宿主', async (t) => {
  const env = environment(t);
  const paths = [join(env.directory, 'a'), join(env.directory, 'b')];
  const children = [
    env.worker('运行一', 'write', '项目一', paths),
    env.worker('运行二', 'write', '项目一', [...paths].reverse()),
  ];
  const results = await startTogether(children);
  assert.equal(
    results.filter((result) => status(result) === 'acquired').length,
    1,
  );
  const rows = listResourceOccupancies(env.database);
  assert.equal(rows.length, 3);
  assert.equal(new Set(rows.map((row) => row.hostProcessId)).size, 1);
  await Promise.all(children.map((child) => child.finish()));
});

await test('真实读宿主释放自己的占用后，另一个读宿主仍阻止写入', async (t) => {
  const env = environment(t);
  const readers = [env.worker('读一', 'read'), env.worker('读二', 'read')];
  assert.ok(
    (await startTogether(readers)).every(
      (result) => status(result) === 'acquired',
    ),
  );
  await readers[0]?.finish();
  assert.equal(listResourceOccupancies(env.database).length, 2);
  const writer = env.worker('写入', 'write');
  assert.equal(status((await startTogether([writer]))[0]), 'conflict');
  await writer.finish();
  await readers[1]?.finish();
  const after = env.worker('写入后', 'write');
  assert.equal(status((await startTogether([after]))[0]), 'acquired');
  await after.finish();
});

await test('真实宿主硬退出后占用保留，新启动仅报告冲突，其他工作树可用', async (t) => {
  const env = environment(t);
  const original = env.worker('硬崩溃', 'write');
  assert.equal(status((await startTogether([original]))[0]), 'acquired');
  const before = listResourceOccupancies(env.database);
  original.kill();
  assert.equal((await original.completed).signal, 'SIGKILL');
  assert.deepEqual(listResourceOccupancies(env.database), before);
  const blocked = env.worker('被阻止', 'read');
  assert.equal(status((await startTogether([blocked]))[0]), 'conflict');
  await blocked.finish();
  assert.deepEqual(listResourceOccupancies(env.database), before);
  const available = env.worker('其他树', 'write', '项目一', [
    join(env.directory, 'other'),
  ]);
  assert.equal(status((await startTogether([available]))[0]), 'acquired');
  await available.finish();
  assert.deepEqual(listResourceOccupancies(env.database), before);
});

await test('受管子进程命令变化导致退出未知，真实关闭证明仍保留占用', async (t) => {
  const env = environment(t);
  const scope = createProcessScope({
    database: env.database,
    runId: '未知退出',
    graceMs: 0,
    killWaitMs: 100,
  });
  acquireResources(env.database, {
    host: scope.host,
    resources: [
      {
        resource: {
          kind: 'workspace',
          projectId: '项目一',
          path: join(env.directory, 'tree'),
        },
        access: 'write',
      },
    ],
  });
  const before = listResourceOccupancies(env.database);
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
        "process.stdin.once('data', () => { process.title = 'sofa_changed_identity'; process.stdout.write('changed'); }); setInterval(() => {}, 1000)",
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
    assert.equal(closure.results[0]?.status, 'unknown');
    // 即使有人填写数据库结束标记，也不能把仍活动的子进程当作已退出。
    env.database.db.run(
      sql`UPDATE processes SET ended_at = '假结束' WHERE host_process_id = ${scope.host.id}`,
    );
    assert.deepEqual(
      releaseResources(env.database, { host: scope.host, closure }),
      { status: 'retained', reason: 'exit-unconfirmed' },
    );
    assert.deepEqual(listResourceOccupancies(env.database), before);
    const blocked = createProcessScope({
      database: env.database,
      runId: '被阻止',
    });
    try {
      assert.equal(
        acquireResources(env.database, {
          host: blocked.host,
          resources: [
            {
              resource: {
                kind: 'workspace',
                projectId: '项目一',
                path: join(env.directory, 'tree'),
              },
              access: 'read',
            },
          ],
        }).status,
        'conflict',
      );
    } finally {
      await blocked.close();
    }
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
