import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openDatabase } from '../src/modules/storage/index.js';
import { listResourceOccupancies } from '../src/modules/coordination/index.js';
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
  assert.deepEqual(listResourceOccupancies(env.database), []);
});
