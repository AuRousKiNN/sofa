import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import { openDatabase } from '../src/modules/storage/index.js';
import { repositoryPath } from './probe-support.js';

function initializer(scope: string, path: string, count = 1) {
  const url = pathToFileURL(
    join(repositoryPath, 'dist/modules/storage/index.js'),
  ).href;
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { once } from 'node:events';
    import { openDatabase } from ${JSON.stringify(url)};
    process.stdout.write('ready');
    await once(process.stdin, 'data');
    const options = ${JSON.stringify({ scope, path, busyTimeoutMs: 2000 })};
    for (let index = 0; index < ${count}; index++) {
      const database = openDatabase({ ...options, path: ${count} === 1 ? options.path : options.path + '-' + index });
      if (${count} > 1) database.transaction(() => {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
      });
      database.close();
    }
  `,
    ],
    { signal: AbortSignal.timeout(10_000) },
  );
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.once('data', () => resolve());
    child.once('error', reject);
    child.once('close', () =>
      reject(new Error(`子进程未就绪即退出：${stderr}`)),
    );
  });
  const completed = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0 && signal === null) resolve();
      else reject(new Error(`首次初始化失败（${code}, ${signal}）：${stderr}`));
    });
  });
  return { ready, completed, start: () => child.stdin.end('start') };
}

for (const scope of ['global', 'project'] as const) {
  await test(`${scope} 三个真实进程同时首次打开，仅完整初始化一次`, async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'sofa-storage-processes-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, 'shared.db');
    const children = Array.from({ length: 3 }, () => initializer(scope, path));
    // 两组 Promise 立即登记并等待全部退出，失败也不遗留子进程。
    const completed = Promise.allSettled(
      children.map((child) => child.completed),
    );
    const readiness = await Promise.allSettled(
      children.map((child) => child.ready),
    );
    for (const child of children) child.start();
    const results = await completed;
    for (const result of [...readiness, ...results]) {
      if (result.status === 'rejected') throw result.reason;
    }
    const database = openDatabase({ scope, path });
    try {
      assert.equal(
        database.db.all(sql`SELECT * FROM __drizzle_migrations`).length,
        readdirSync(
          join(repositoryPath, 'src/modules/storage/migrations', scope),
        ).length,
      );
    } finally {
      database.close();
    }
  });
}

await test('首次建库与 WAL 模式切换的真实并发竞争均在有界等待内完成', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-storage-wal-race-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'shared.db');
  const children = Array.from({ length: 16 }, () =>
    initializer('global', path, 100),
  );
  const completed = Promise.allSettled(
    children.map((child) => child.completed),
  );
  const readiness = await Promise.allSettled(
    children.map((child) => child.ready),
  );
  for (const child of children) child.start();
  const results = await completed;
  for (const result of [...readiness, ...results])
    if (result.status === 'rejected') throw result.reason;
  for (let index = 0; index < 100; index++) {
    const database = openDatabase({
      scope: 'global',
      path: `${path}-${index}`,
    });
    try {
      assert.deepEqual(database.db.all(sql`PRAGMA journal_mode`), [
        { journal_mode: 'wal' },
      ]);
      assert.equal(
        database.db.all(sql`SELECT * FROM __drizzle_migrations`).length,
        readdirSync(
          join(repositoryPath, 'src/modules/storage/migrations/global'),
        ).length,
      );
    } finally {
      database.close();
    }
  }
});

await test('兼容的 DELETE 模式库存在短暂读事务时，打开等待 WAL 切换并保留数据', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-storage-wal-reader-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'shared.db');
  const seeded = openDatabase({ scope: 'global', path });
  seeded.db.run(
    sql`INSERT INTO projects (project_id, main_workspace_path) VALUES ('回归项目', '/原工作区')`,
  );
  seeded.close();
  const rollback = new DatabaseSync(path);
  try {
    rollback.exec('PRAGMA journal_mode = DELETE');
  } finally {
    rollback.close();
  }
  const holder = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { DatabaseSync } from 'node:sqlite';
    const database = new DatabaseSync(${JSON.stringify(path)});
    database.exec('BEGIN');
    database.prepare('SELECT * FROM projects').all();
    process.stdout.write('ready');
    setTimeout(() => { database.exec('COMMIT'); database.close(); }, 200);
  `,
    ],
    { signal: AbortSignal.timeout(10000) },
  );
  let stderr = '';
  holder.stderr.setEncoding('utf8');
  holder.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const completed = new Promise<number | null>((resolve) => {
    holder.once('close', (code) => resolve(code));
  });
  const ready = new Promise<void>((resolve, reject) => {
    holder.stdout.once('data', () => resolve());
    holder.once('error', reject);
    holder.once('close', () =>
      reject(new Error(`读事务未就绪即退出：${stderr}`)),
    );
  });
  let database;
  try {
    await ready;
    database = openDatabase({ scope: 'global', path, busyTimeoutMs: 2000 });
    assert.deepEqual(database.db.all(sql`PRAGMA journal_mode`), [
      { journal_mode: 'wal' },
    ]);
    assert.deepEqual(database.db.all(sql`SELECT project_id FROM projects`), [
      { project_id: '回归项目' },
    ]);
  } finally {
    database?.close();
    const code = await completed;
    assert.equal(code, 0, stderr);
  }
});
