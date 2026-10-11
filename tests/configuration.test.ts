import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import { createConfiguration } from '../src/modules/configuration/index.js';
import { openDatabase } from '../src/modules/storage/index.js';
import { repositoryPath } from './probe-support.js';

function initializer(path: string, key: string, value: unknown) {
  const storageUrl = pathToFileURL(
    join(repositoryPath, 'dist/modules/storage/index.js'),
  ).href;
  const configurationUrl = pathToFileURL(
    join(repositoryPath, 'dist/modules/configuration/index.js'),
  ).href;
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { once } from 'node:events';
    import { openDatabase } from ${JSON.stringify(storageUrl)};
    import { createConfiguration } from ${JSON.stringify(configurationUrl)};
    process.stdout.write('ready');
    await once(process.stdin, 'data');
    const database = openDatabase({scope:'global', path:${JSON.stringify(path)}, busyTimeoutMs:2000});
    try {
      const configuration = createConfiguration({globalDatabase:database});
      configuration.set('global', ${JSON.stringify(key)}, ${JSON.stringify(value)});
      configuration.snapshot({}, {requireQuality:false});
    } finally { database.close(); }
  `,
    ],
    { signal: AbortSignal.timeout(10000) },
  );
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.once('data', () => resolve());
    child.once('error', reject);
    child.once('close', () => reject(new Error(`配置进程未就绪：${stderr}`)));
  });
  const completed = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0 && signal === null) resolve();
      else reject(new Error(`配置初始化失败（${code}, ${signal}）：${stderr}`));
    });
  });
  return { ready, completed, start: () => child.stdin.end('start') };
}
await test('三个真实进程并发建立全局初始配置，后续打开保留各字段修改', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-config-concurrency-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'global.db');
  const children = [
    initializer(path, 'codex.fast_mode', true),
    initializer(path, 'codex.turn_timeout_s', 600),
    initializer(path, 'codex.startup_timeout_s', 45),
  ];
  const completed = Promise.allSettled(
    children.map((child) => child.completed),
  );
  const readiness = await Promise.allSettled(
    children.map((child) => child.ready),
  );
  for (const child of children) child.start();
  for (const result of [...readiness, ...(await completed)])
    if (result.status === 'rejected') throw result.reason;
  const database = openDatabase({ scope: 'global', path });
  try {
    const configuration = createConfiguration({ globalDatabase: database });
    assert.equal(
      database.db.all(sql`SELECT * FROM configuration_initialization`).length,
      1,
    );
    const values = configuration.snapshot({}, { requireQuality: false }).values;
    assert.equal(values.codex.fast_mode, true);
    assert.equal(values.codex.turn_timeout_s, 600);
    assert.equal(values.codex.startup_timeout_s, 45);
    assert.equal(values.codex.shutdown_grace_s, 10);
    assert.equal(values.agents.planner.model, 'gpt-6-astra');
  } finally {
    database.close();
  }
});
