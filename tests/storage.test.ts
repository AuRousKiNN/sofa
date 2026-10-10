import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import { openDatabase } from '../src/modules/storage/index.js';
import { repositoryPath } from './probe-support.js';

function initializer(scope: string, path: string) {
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
    const database = openDatabase(${JSON.stringify({ scope, path, busyTimeoutMs: 2000 })});
    database.close();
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
