import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import {
  backupDatabase,
  migrateDatabase,
  openDatabase,
  SchemaCompatibilityError,
} from '../src/modules/storage/index.js';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { repositoryPath } from './probe-support.js';

function initializer(path: string) {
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
    const options = ${JSON.stringify({ scope: 'global', path, busyTimeoutMs: 2000 })};
    const database = openDatabase(options);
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

await test('三个真实进程同时首次打开，仅完整初始化一次', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-storage-processes-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'shared.db');
  const children = Array.from({ length: 3 }, () => initializer(path));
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
  const database = openDatabase({ scope: 'global', path });
  try {
    assert.equal(
      database.db.all(sql`SELECT * FROM __drizzle_migrations`).length,
      readdirSync(
        join(repositoryPath, 'src/modules/storage/migrations', 'global'),
      ).length,
    );
  } finally {
    database.close();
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

// 还原阶段 2 发布时的库与历史数据；实际备份、升级和后续操作走生产 Interface/CLI。
function legacyDatabase(path: string) {
  const migrations = readMigrationFiles({
    migrationsFolder: join(
      repositoryPath,
      'src/modules/storage/migrations/global',
    ),
  });
  const lastPrevious = migrations.findIndex((migration) =>
    migration.name.endsWith('_project_registration'),
  );
  assert.ok(lastPrevious >= 0);
  const client = new DatabaseSync(path);
  client.exec(`CREATE TABLE __drizzle_migrations (
  id INTEGER PRIMARY KEY,
  hash text NOT NULL,
  created_at numeric,
  name text,
  applied_at TEXT
)`);
  const record = client.prepare(
    'INSERT INTO __drizzle_migrations (hash, created_at, name, applied_at) VALUES (?, ?, ?, ?)',
  );
  for (const migration of migrations.slice(0, lastPrevious + 1)) {
    for (const statement of migration.sql) client.exec(statement);
    record.run(
      migration.hash,
      migration.folderMillis,
      migration.name,
      '旧版本安装',
    );
  }
  client.exec(`PRAGMA journal_mode = WAL;
PRAGMA wal_autocheckpoint = 0;
INSERT INTO projects (project_id, main_workspace_path) VALUES ('历史项目', '/历史工作区');
INSERT INTO processes (run_id, kind, pid, start_marker, command, started_at, ended_at) VALUES ('历史运行', 'host', 100, '旧标记', '旧宿主', '过去', '过去结束');
INSERT INTO runs (run_id, project_id, workspace_path, host_process_id, workflow, status, created_at, started_at, ended_at) VALUES ('历史运行', '历史项目', '/历史工作区', 1, 'global:quality', 'success', '过去', '过去', '过去结束');
INSERT INTO run_events (run_id, host_process_id, kind, workflow, status, recorded_at) VALUES ('历史运行', 1, 'finished', 'global:quality', 'success', '过去结束');
INSERT INTO configuration (key, value) VALUES ('defaults.model', '"升级前模型"');
INSERT INTO configuration_initialization (singleton) VALUES (1);`);
  return client;
}

await test('旧版本安装先备份再升级，历史与配置保留，随后可继续通过 CLI 读写', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-maintenance-'));
  const path = join(directory, '.sofa/sofa.db');
  // 显式制备既有安装，普通启动负责拒绝自动升级。
  mkdirSync(join(directory, '.sofa'));
  const legacy = legacyDatabase(path);
  t.after(() => {
    if (legacy.isOpen) legacy.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const previousHistory = legacy
    .prepare(
      'SELECT id, hash, created_at, name FROM __drizzle_migrations ORDER BY id',
    )
    .all()
    .map((row) => ({ ...row }));
  assert.throws(
    () => openDatabase({ scope: 'global', path }),
    (error: unknown) =>
      error instanceof SchemaCompatibilityError &&
      error.reason === 'upgrade-required',
  );

  const destination = join(directory, 'before-upgrade.db');
  await backupDatabase({ path, destination });
  await assert.rejects(backupDatabase({ path, destination }), /backup/);
  legacy.close();
  migrateDatabase({ scope: 'global', path });
  const current = openDatabase({ scope: 'global', path });
  try {
    assert.deepEqual(
      current.db.all(
        sql`SELECT run_id, project_id, workspace_path, status FROM runs`,
      ),
      [
        {
          run_id: '历史运行',
          project_id: '历史项目',
          workspace_path: '/历史工作区',
          status: 'success',
        },
      ],
    );
    assert.deepEqual(
      current.db.all(
        sql`SELECT pid, start_marker, command, ended_at FROM processes`,
      ),
      [
        {
          pid: 100,
          start_marker: '旧标记',
          command: '旧宿主',
          ended_at: '过去结束',
        },
      ],
    );
    assert.deepEqual(current.db.all(sql`SELECT kind, status FROM run_events`), [
      { kind: 'finished', status: 'success' },
    ]);
    assert.deepEqual(
      current.db
        .all(
          sql`SELECT id, hash, created_at, name FROM __drizzle_migrations ORDER BY id`,
        )
        .slice(0, previousHistory.length),
      previousHistory,
    );
    assert.deepEqual(current.db.all(sql`SELECT * FROM run_phases`), []);
  } finally {
    current.close();
  }
  function cli(args: readonly string[]) {
    const result = spawnSync(
      process.execPath,
      [join(repositoryPath, 'dist/main.js'), ...args],
      {
        cwd: directory,
        env: { ...process.env, HOME: directory },
        encoding: 'utf8',
        timeout: 10000,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  assert.deepEqual(
    JSON.parse(cli(['config', 'get', 'defaults.model', '--global'])),
    {
      values: { defaults: { model: '升级前模型' } },
      sources: { 'defaults.model': 'global' },
    },
  );
  cli(['config', 'set', 'codex.fast_mode', 'true', '--global']);
  assert.deepEqual(
    JSON.parse(cli(['config', 'get', 'codex.fast_mode', '--global'])),
    {
      values: { codex: { fast_mode: true } },
      sources: { 'codex.fast_mode': 'global' },
    },
  );
  assert.match(cli(['runs', 'show', '历史运行']), /历史运行|历史工作区/);

  const copy = new DatabaseSync(destination, { readOnly: true });
  try {
    assert.deepEqual(
      copy
        .prepare(
          'SELECT id, hash, created_at, name FROM __drizzle_migrations ORDER BY id',
        )
        .all()
        .map((row) => ({ ...row })),
      previousHistory,
    );
    assert.equal(
      copy
        .prepare("SELECT value FROM configuration WHERE key = 'defaults.model'")
        .get()?.value,
      '"升级前模型"',
    );
    assert.deepEqual(
      copy
        .prepare(
          "SELECT value FROM configuration WHERE key = 'codex.fast_mode'",
        )
        .all(),
      [],
    );
  } finally {
    copy.close();
  }
});
