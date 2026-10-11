import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { createStorage } from './database.js';
import {
  backupDatabase,
  migrateDatabase,
  openDatabase,
  projectIdentity,
  projects,
  SchemaCompatibilityError,
  StorageOperationError,
} from './index.js';
import type {
  DatabaseOptions,
  DatabaseScope,
  StorageDatabase,
} from './index.js';

const scopes: readonly DatabaseScope[] = ['global', 'project'];
const released = fileURLToPath(new URL('./migrations/', import.meta.url));

function environment(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-storage-'));
  const connections: StorageDatabase[] = [];
  t.after(() => {
    for (const connection of connections) connection.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    directory,
    options(scope: DatabaseScope, name = scope): DatabaseOptions {
      return { scope, path: join(directory, name, 'database.db') };
    },
    track(connection: StorageDatabase): StorageDatabase {
      connections.push(connection);
      return connection;
    },
  };
}

function compatibleReason(reason: string) {
  return (error: unknown) => {
    assert.ok(error instanceof SchemaCompatibilityError);
    assert.equal(error.reason, reason);
    assert.match(error.message, /SOFA skill/);
    return true;
  };
}

function table(scope: DatabaseScope): string {
  return scope === 'global' ? 'projects' : 'project_identity';
}

function seed(database: StorageDatabase): void {
  if (database.scope === 'global') {
    database.db
      .insert(projects)
      .values({ projectId: '项目一', mainWorkspacePath: '/工作区' })
      .run();
  } else {
    database.db.insert(projectIdentity).values({ projectId: '项目一' }).run();
  }
}

// 历史库按当时已有列写入，不能使用当前 Drizzle 表声明新增的字段。
function seedLegacy(database: StorageDatabase): void {
  if (database.scope === 'global')
    database.db.run(
      sql`INSERT INTO projects (project_id, main_workspace_path) VALUES ('项目一', '/工作区')`,
    );
  else
    database.db.run(
      sql`INSERT INTO project_identity (project_id) VALUES ('项目一')`,
    );
}

function data(database: StorageDatabase) {
  return database.db
    .all<Record<string, unknown>>(
      sql.raw(`SELECT * FROM ${table(database.scope)}`),
    )
    .map((row) => ({ common_directory: null, ...row }));
}

function history(database: StorageDatabase) {
  return database.db.all(sql`SELECT * FROM __drizzle_migrations ORDER BY id`);
}

function migrationFixture(directory: string) {
  const directories = {
    global: join(directory, 'global'),
    project: join(directory, 'project'),
  };
  for (const scope of scopes)
    cpSync(join(released, scope), directories[scope], { recursive: true });
  return directories;
}

function upgradePath(directory: string): string {
  // 测试升级始终排在已发布迁移之后，避免真实追加迁移改变测试前缀。
  const upgrade = join(directory, '20990101000000_add_note');
  mkdirSync(upgrade, { recursive: true });
  return join(upgrade, 'migration.sql');
}

for (const scope of scopes) {
  await test(`${scope} 新库初始化、类型化读写和兼容重开，保留迁移历史`, (t) => {
    const env = environment(t);
    const options = env.options(scope);
    const database = env.track(openDatabase(options));
    assert.equal(database.scope, scope);
    assert.equal(database.path, options.path);
    seed(database);
    const before = data(database);
    const migrations = history(database);
    assert.equal(migrations.length, readdirSync(join(released, scope)).length);
    assert.deepEqual(database.db.all(sql`PRAGMA foreign_keys`), [
      { foreign_keys: 1 },
    ]);
    assert.deepEqual(database.db.all(sql`PRAGMA journal_mode`), [
      { journal_mode: 'wal' },
    ]);
    database.close();
    database.close();
    assert.throws(() => data(database));
    const reopened = env.track(openDatabase(options));
    assert.deepEqual(data(reopened), before);
    assert.deepEqual(history(reopened), migrations);
    migrateDatabase(options);
    assert.deepEqual(history(reopened), migrations);
  });

  await test(`${scope} 同步短事务整体提交、原始异常回滚和失败后复用`, (t) => {
    const env = environment(t);
    const database = env.track(openDatabase(env.options(scope)));
    const inserted = database.transaction(() => {
      seed(database);
      return '已提交';
    });
    assert.equal(inserted, '已提交');
    const before = data(database);
    const failure = new Error('后一个 repository 保存失败');
    assert.throws(
      () =>
        database.transaction((executor) => {
          executor.run(
            sql.raw(`UPDATE ${table(scope)} SET project_id = '应回滚'`),
          );
          throw failure;
        }),
      (error: unknown) => error === failure,
    );
    assert.deepEqual(data(database), before);
    assert.throws(() =>
      database.transaction((executor) => {
        executor.run(
          sql.raw(`UPDATE ${table(scope)} SET project_id = '应回滚'`),
        );
        seed(database);
      }),
    );
    assert.deepEqual(data(database), before);
    database.transaction((executor) => {
      executor.run(sql.raw(`UPDATE ${table(scope)} SET project_id = '最终值'`));
    });
    assert.notDeepEqual(data(database), before);
  });

  await test(`${scope} 短事务拒绝嵌套与运行时 Promise，并回滚已发生写入`, (t) => {
    const env = environment(t);
    const database = env.track(openDatabase(env.options(scope)));
    assert.throws(
      () =>
        database.transaction(() => {
          seed(database);
          database.transaction(() => 1);
        }),
      /嵌套/,
    );
    assert.deepEqual(data(database), []);
    // 模拟未经 TypeScript 校验的调用者；公开签名另有编译期负例。
    assert.throws(
      () =>
        Reflect.apply(database.transaction, database, [
          () => {
            seed(database);
            return Promise.resolve(1);
          },
        ]),
      /必须同步/,
    );
    assert.deepEqual(data(database), []);
    assert.throws(
      () =>
        database.transaction(() => {
          seed(database);
          database.close();
        }),
      /不能在短事务中关闭/,
    );
    assert.deepEqual(data(database), []);
    database.transaction(() => seed(database));
    assert.equal(data(database).length, 1);
  });

  await test(`${scope} 写锁有界等待，未取得锁不执行回调，释放后连接可复用`, (t) => {
    const env = environment(t);
    const options = { ...env.options(scope), busyTimeoutMs: 40 };
    const database = env.track(openDatabase(options));
    const competitor = new DatabaseSync(options.path);
    try {
      competitor.exec('BEGIN IMMEDIATE');
      let entered = false;
      const started = performance.now();
      assert.throws(
        () =>
          database.transaction(() => {
            entered = true;
          }),
        /locked/,
      );
      assert.equal(entered, false);
      assert.ok(performance.now() - started < 5000, '写锁等待必须有界');
      competitor.exec('ROLLBACK');
      database.transaction(() => seed(database));
      assert.equal(data(database).length, 1);
    } finally {
      competitor.close();
    }
  });

  await test(`${scope} WAL 尚未 checkpoint 时备份可独立读回数据和迁移记录`, async (t) => {
    const env = environment(t);
    const options = env.options(scope);
    const database = env.track(openDatabase(options));
    database.db.run(sql`PRAGMA wal_autocheckpoint = 0`);
    seed(database);
    assert.ok(existsSync(`${options.path}-wal`));
    const destination = join(env.directory, 'backup', `${scope}.db`);
    assert.equal(
      await backupDatabase({ path: options.path, destination }),
      destination,
    );
    assert.ok(!existsSync(`${destination}-wal`));
    const copy = env.track(openDatabase({ scope, path: destination }));
    assert.deepEqual(data(copy), data(database));
    assert.deepEqual(history(copy), history(database));
    database.db.run(
      sql.raw(`UPDATE ${table(scope)} SET project_id = '后续修改'`),
    );
    assert.notDeepEqual(data(copy), data(database));
  });

  await test(`${scope} 拒绝旧 schema 普通启动；显式升级保留数据、填充新字段并可重试`, async (t) => {
    const env = environment(t);
    const options = env.options(scope);
    const database = env.track(openDatabase(options));
    seed(database);
    const oldHistory = history(database);
    const before = data(database);
    const directories = migrationFixture(join(env.directory, 'migrations'));
    writeFileSync(
      upgradePath(directories[scope]),
      `ALTER TABLE ${table(scope)} ADD COLUMN note TEXT NOT NULL DEFAULT '迁移默认值';`,
    );
    const next = createStorage(directories);
    assert.throws(
      () => next.openDatabase(options),
      compatibleReason('upgrade-required'),
    );
    assert.deepEqual(data(database), before);
    assert.deepEqual(history(database), oldHistory);
    assert.throws(() =>
      database.db.all(sql.raw(`SELECT note FROM ${table(scope)}`)),
    );
    // 备份入口不要求旧库通过当前版本兼容检查。
    await backupDatabase({
      path: options.path,
      destination: join(env.directory, 'old-backup.db'),
    });
    database.close();
    next.migrateDatabase(options);
    const upgraded = env.track(next.openDatabase(options));
    assert.deepEqual(
      data(upgraded),
      before.map((row) => {
        assert.ok(typeof row === 'object' && row !== null);
        return { ...row, note: '迁移默认值' };
      }),
    );
    assert.equal(history(upgraded).length, oldHistory.length + 1);
    const currentHistory = history(upgraded);
    next.migrateDatabase(options);
    assert.deepEqual(history(upgraded), currentHistory);
    assert.throws(() => openDatabase(options), compatibleReason('newer'));
  });

  await test(`${scope} 迁移中途失败整体回滚 schema、数据和历史，修复后重试`, (t) => {
    const env = environment(t);
    const options = env.options(scope);
    const database = env.track(openDatabase(options));
    seed(database);
    const before = data(database);
    const oldHistory = history(database);
    const directories = migrationFixture(join(env.directory, 'migrations'));
    const migration = upgradePath(directories[scope]);
    const good = `ALTER TABLE ${table(scope)} ADD COLUMN note TEXT NOT NULL DEFAULT '保留';`;
    writeFileSync(
      migration,
      `${good}\n--> statement-breakpoint\nUPDATE ${table(scope)} SET project_id = '应回滚';\n--> statement-breakpoint\nINSERT INTO missing_table VALUES (1);`,
    );
    const next = createStorage(directories);
    assert.throws(
      () => next.migrateDatabase(options),
      (error: unknown) => {
        assert.ok(error instanceof StorageOperationError);
        assert.equal(error.operation, 'migrate');
        assert.ok(error.cause instanceof Error);
        assert.match(error.cause.message, /missing_table/);
        return true;
      },
    );
    assert.deepEqual(data(database), before);
    assert.deepEqual(history(database), oldHistory);
    assert.throws(() =>
      database.db.all(sql.raw(`SELECT note FROM ${table(scope)}`)),
    );
    database.transaction(() =>
      database.db.run(
        sql.raw(`UPDATE ${table(scope)} SET project_id = '失败后可写'`),
      ),
    );
    writeFileSync(migration, good);
    next.migrateDatabase(options);
    const upgraded = env.track(next.openDatabase(options));
    assert.equal(history(upgraded).length, oldHistory.length + 1);
    assert.deepEqual(
      upgraded.db.all(sql.raw(`SELECT project_id, note FROM ${table(scope)}`)),
      [{ project_id: '失败后可写', note: '保留' }],
    );
  });

  await test(`${scope} 首次建库失败连迁移历史一起回滚，修复后重新初始化`, (t) => {
    const env = environment(t);
    const options = env.options(scope);
    const directories = migrationFixture(join(env.directory, 'migrations'));
    const initialName = readdirSync(directories[scope])[0];
    assert.ok(initialName);
    const initial = join(directories[scope], initialName, 'migration.sql');
    const good = readFileSync(initial, 'utf8');
    writeFileSync(
      initial,
      `${good}\n--> statement-breakpoint\nINSERT INTO missing_table VALUES (1);`,
    );
    const storage = createStorage(directories);
    assert.throws(() => storage.openDatabase(options), StorageOperationError);
    const failed = new DatabaseSync(options.path, { readOnly: true });
    try {
      assert.deepEqual(
        failed
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'",
          )
          .all(),
        [],
      );
    } finally {
      failed.close();
    }
    writeFileSync(initial, good);
    const recovered = env.track(storage.openDatabase(options));
    seed(recovered);
    assert.equal(
      history(recovered).length,
      readdirSync(join(released, scope)).length,
    );
  });

  await test(`${scope} 未识别数据库被拒绝，用户表和原始文件不变`, (t) => {
    const env = environment(t);
    const options = env.options(scope);
    mkdirSync(join(env.directory, scope));
    const foreign = new DatabaseSync(options.path);
    foreign.exec(
      "CREATE TABLE user_data (value TEXT); INSERT INTO user_data VALUES ('保留');",
    );
    foreign.close();
    const before = readFileSync(options.path);
    assert.throws(
      () => openDatabase(options),
      compatibleReason('unrecognized'),
    );
    assert.throws(
      () => migrateDatabase(options),
      compatibleReason('unrecognized'),
    );
    assert.deepEqual(readFileSync(options.path), before);
  });

  for (const mutation of [
    {
      name: '删除业务表',
      statement: `DROP TABLE ${table(scope)}`,
      reason: 'schema-mismatch',
    },
    {
      name: '增加未知列',
      statement: `ALTER TABLE ${table(scope)} ADD COLUMN unexpected TEXT`,
      reason: 'schema-mismatch',
    },
    {
      name: '增加未知索引',
      statement: `CREATE INDEX unknown_index ON ${table(scope)} (project_id)`,
      reason: 'schema-mismatch',
    },
    {
      name: '迁移哈希损坏',
      statement: "UPDATE __drizzle_migrations SET hash = '篡改'",
      reason: 'history-mismatch',
    },
    {
      name: '迁移名称损坏',
      statement: "UPDATE __drizzle_migrations SET name = '未知'",
      reason: 'history-mismatch',
    },
  ]) {
    await test(`${scope} ${mutation.name} 时拒绝打开及迁移，不修补现场`, (t) => {
      const env = environment(t);
      const options = env.options(scope);
      const database = env.track(openDatabase(options));
      database.db.run(sql.raw(mutation.statement));
      const before = database.db.all(
        sql`SELECT * FROM sqlite_schema ORDER BY name`,
      );
      assert.throws(
        () => openDatabase(options),
        compatibleReason(mutation.reason),
      );
      assert.throws(
        () => migrateDatabase(options),
        compatibleReason(mutation.reason),
      );
      assert.deepEqual(
        database.db.all(sql`SELECT * FROM sqlite_schema ORDER BY name`),
        before,
      );
    });
  }
}

await test('全局库和项目库不能混用，项目库最多保留一个身份', (t) => {
  const env = environment(t);
  for (const scope of scopes) {
    const options = env.options(scope);
    const database = env.track(openDatabase(options));
    seed(database);
    const wrong: DatabaseOptions = {
      ...options,
      scope: scope === 'global' ? 'project' : 'global',
    };
    assert.throws(
      () => openDatabase(wrong),
      compatibleReason('history-mismatch'),
    );
    assert.throws(
      () => migrateDatabase(wrong),
      compatibleReason('history-mismatch'),
    );
    assert.equal(data(database).length, 1);
    if (scope === 'project') {
      assert.throws(() =>
        database.db
          .insert(projectIdentity)
          .values({ singleton: 2, projectId: '项目二' })
          .run(),
      );
      assert.equal(data(database).length, 1);
    }
  }
});

await test('备份拒绝覆盖已有目标和源库；失败保留源库及既有目标', async (t) => {
  const env = environment(t);
  const options = env.options('global');
  const database = env.track(openDatabase(options));
  seed(database);
  const before = data(database);
  const destination = join(env.directory, 'existing.db');
  writeFileSync(destination, '用户原文件');
  await assert.rejects(
    backupDatabase({ path: options.path, destination }),
    StorageOperationError,
  );
  assert.equal(readFileSync(destination, 'utf8'), '用户原文件');
  await assert.rejects(
    backupDatabase({ path: options.path, destination: options.path }),
    StorageOperationError,
  );
  assert.deepEqual(data(database), before);
  const missing = join(env.directory, 'missing.db');
  const failedTarget = join(env.directory, 'failed.db');
  await assert.rejects(
    backupDatabase({ path: missing, destination: failedTarget }),
    StorageOperationError,
  );
  assert.ok(!existsSync(missing));
  assert.ok(!existsSync(failedTarget));
});

await test('备份内容损坏时删除本次失败副本，保留源文件', async (t) => {
  const env = environment(t);
  const source = join(env.directory, 'damaged.db');
  const target = join(env.directory, 'failed.db');
  const client = new DatabaseSync(source);
  client.exec('CREATE TABLE data (value TEXT);');
  client.close();
  // 保留有效 SQLite 页头，损坏 schema 页面以触发备份或完整性检查失败。
  const bytes = readFileSync(source);
  bytes.fill(0xff, 100, 120);
  writeFileSync(source, bytes);
  await assert.rejects(
    backupDatabase({ path: source, destination: target }),
    StorageOperationError,
  );
  assert.deepEqual(readFileSync(source), bytes);
  assert.ok(!existsSync(target));
});

await test('路径和超时参数先校验；显式迁移不创建缺失库', (t) => {
  const env = environment(t);
  assert.throws(
    () => openDatabase({ scope: 'global', path: 'relative.db' }),
    TypeError,
  );
  for (const busyTimeoutMs of [-1, 1.5, 60_001, Number.NaN]) {
    assert.throws(
      () => openDatabase({ ...env.options('global'), busyTimeoutMs }),
      RangeError,
    );
  }
  const options = env.options('global');
  assert.throws(() => migrateDatabase(options), StorageOperationError);
  assert.ok(!existsSync(options.path));
});

// 编译期合同：异步回调不能传给短事务。
export async function assertSynchronousTransaction(
  database: StorageDatabase,
): Promise<void> {
  // @ts-expect-error 短事务不能在 Promise 完成之前提交。
  await database.transaction(() => Promise.resolve(1));
}

await test('global 1.1 旧库拒绝普通打开，显式新增进程表迁移保留项目身份', (t) => {
  const env = environment(t);
  const options = env.options('global');
  const directories = migrationFixture(join(env.directory, 'previous'));
  const migrations = readdirSync(directories.global).sort();
  for (const name of migrations.slice(1))
    rmSync(join(directories.global, name), { recursive: true });
  const previous = createStorage(directories);
  const database = env.track(previous.openDatabase(options));
  seedLegacy(database);
  const before = data(database);
  const oldHistory = history(database);
  assert.throws(() => database.db.all(sql`SELECT * FROM processes`));
  assert.throws(
    () => openDatabase(options),
    compatibleReason('upgrade-required'),
  );
  assert.deepEqual(data(database), before);
  assert.deepEqual(history(database), oldHistory);
  database.close();
  migrateDatabase(options);
  const current = env.track(openDatabase(options));
  assert.deepEqual(data(current), before);
  assert.deepEqual(current.db.all(sql`SELECT * FROM processes`), []);
  assert.equal(history(current).length, migrations.length);
});

await test('global 1.2 旧库升级保留宿主及子进程历史，新增占用表', (t) => {
  const env = environment(t);
  const options = env.options('global');
  const directories = migrationFixture(join(env.directory, 'previous-1.2'));
  const migrations = readdirSync(directories.global).sort();
  for (const name of migrations.slice(2))
    rmSync(join(directories.global, name), { recursive: true });
  const previous = createStorage(directories);
  const database = env.track(previous.openDatabase(options));
  seedLegacy(database);
  database.db.run(
    sql`INSERT INTO processes (run_id, kind, pid, start_marker, command, started_at) VALUES ('旧运行', 'host', 100, '旧启动标记', '旧宿主命令', '旧时间')`,
  );
  database.db.run(
    sql`INSERT INTO processes (run_id, host_process_id, kind, pid, start_marker, command, started_at, ended_at) VALUES ('旧运行', 1, 'command', 101, '子启动标记', '子命令', '旧时间', '退出时间')`,
  );
  const records = database.db.all(sql`SELECT * FROM processes ORDER BY id`);
  const before = data(database);
  assert.throws(
    () => openDatabase(options),
    compatibleReason('upgrade-required'),
  );
  assert.deepEqual(
    database.db.all(sql`SELECT * FROM processes ORDER BY id`),
    records,
  );
  database.close();
  migrateDatabase(options);
  const current = env.track(openDatabase(options));
  assert.deepEqual(data(current), before);
  assert.deepEqual(
    current.db.all(sql`SELECT * FROM processes ORDER BY id`),
    records,
  );
  assert.deepEqual(current.db.all(sql`SELECT * FROM resource_occupancies`), []);
  assert.equal(history(current).length, migrations.length);
});

await test('global 1.3 旧库升级保留进程、占用和项目登记，不推测补建运行事实', (t) => {
  const env = environment(t);
  const options = env.options('global');
  const directories = migrationFixture(join(env.directory, 'previous-1.3'));
  const migrations = readdirSync(directories.global).sort();
  for (const name of migrations.slice(3))
    rmSync(join(directories.global, name), { recursive: true });
  const previous = createStorage(directories);
  const database = env.track(previous.openDatabase(options));
  seedLegacy(database);
  database.db.run(
    sql`INSERT INTO processes (run_id, kind, pid, start_marker, command, started_at) VALUES ('旧运行', 'host', 100, '启动标记', '宿主命令', '旧时间')`,
  );
  database.db.run(
    sql`INSERT INTO resource_occupancies (resource_kind, project_id, resource_key, access, run_id, host_process_id, acquired_at) VALUES ('run', '', '旧运行', 'write', '旧运行', 1, '旧时间')`,
  );
  const records = database.db.all(sql`SELECT * FROM processes ORDER BY id`);
  const occupancies = database.db.all(
    sql`SELECT * FROM resource_occupancies ORDER BY id`,
  );
  const before = data(database);
  const oldHistory = history(database);
  assert.throws(
    () => openDatabase(options),
    compatibleReason('upgrade-required'),
  );
  assert.deepEqual(history(database), oldHistory);
  assert.deepEqual(
    database.db.all(sql`SELECT * FROM resource_occupancies ORDER BY id`),
    occupancies,
  );
  database.close();
  // 这里只验证显式迁移的数据保留；实际 skill 维护须先处理活动/遗留现场。
  migrateDatabase(options);
  const current = env.track(openDatabase(options));
  assert.deepEqual(data(current), before);
  assert.deepEqual(
    current.db.all(sql`SELECT * FROM processes ORDER BY id`),
    records,
  );
  assert.deepEqual(
    current.db.all(sql`SELECT * FROM resource_occupancies ORDER BY id`),
    occupancies,
  );
  assert.deepEqual(current.db.all(sql`SELECT * FROM runs`), []);
  assert.deepEqual(current.db.all(sql`SELECT * FROM run_events`), []);
  assert.deepEqual(history(current).slice(0, oldHistory.length), oldHistory);
  assert.equal(history(current).length, migrations.length);
});

for (const scope of scopes) {
  await test(`${scope} 阶段 1 旧库拒绝自动升级，配置追加迁移保留已有事实`, (t) => {
    const env = environment(t);
    const options = env.options(scope);
    const directories = migrationFixture(
      join(env.directory, 'previous-configuration'),
    );
    const names = readdirSync(directories[scope]).sort();
    const configurationIndex = names.findIndex((name) =>
      name.endsWith('_configuration'),
    );
    assert.ok(configurationIndex >= 0);
    for (const name of names.slice(configurationIndex))
      rmSync(join(directories[scope], name), { recursive: true });
    const previous = createStorage(directories);
    const database = env.track(previous.openDatabase(options));
    seedLegacy(database);
    const before = data(database);
    const oldHistory = history(database);
    assert.throws(
      () => openDatabase(options),
      compatibleReason('upgrade-required'),
    );
    assert.deepEqual(data(database), before);
    assert.deepEqual(history(database), oldHistory);
    database.close();
    migrateDatabase(options);
    const current = env.track(openDatabase(options));
    assert.deepEqual(data(current), before);
    assert.deepEqual(current.db.all(sql`SELECT * FROM configuration`), []);
    assert.deepEqual(history(current).slice(0, oldHistory.length), oldHistory);
    assert.equal(history(current).length, names.length);
  });
}

await test('仅打开已有库不创建路径或初始化未知空库', (t) => {
  const env = environment(t);
  const missing = join(env.directory, 'missing', 'project.db');
  assert.throws(() =>
    openDatabase({ scope: 'project', path: missing, create: false }),
  );
  assert.equal(existsSync(dirname(missing)), false);
  const empty = join(env.directory, 'empty.db');
  writeFileSync(empty, '');
  assert.throws(
    () => openDatabase({ scope: 'project', path: empty, create: false }),
    compatibleReason('unrecognized'),
  );
  assert.equal(statSync(empty).size, 0);
});

for (const scope of scopes) {
  await test(`${scope} 2.2 旧库显式追加项目绑定，保留身份与已有配置`, (t) => {
    const env = environment(t);
    const options = env.options(scope);
    const directories = migrationFixture(
      join(env.directory, 'previous-projects'),
    );
    const names = readdirSync(directories[scope]).sort();
    const projectIndex = names.findIndex((name) =>
      name.endsWith(
        scope === 'global' ? '_project_registration' : '_project_binding',
      ),
    );
    assert.ok(projectIndex >= 0);
    for (const name of names.slice(projectIndex))
      rmSync(join(directories[scope], name), { recursive: true });
    const previous = createStorage(directories);
    const database = env.track(previous.openDatabase(options));
    seedLegacy(database);
    database.db.run(
      sql`INSERT INTO configuration (key, value) VALUES ('defaults.model', '"已有模型"')`,
    );
    const before = data(database);
    const configuration = database.db.all(sql`SELECT * FROM configuration`);
    assert.throws(
      () => openDatabase(options),
      compatibleReason('upgrade-required'),
    );
    database.close();
    migrateDatabase(options);
    const current = env.track(openDatabase(options));
    assert.deepEqual(data(current), before);
    assert.deepEqual(
      current.db.all(sql`SELECT * FROM configuration`),
      configuration,
    );
    assert.equal(
      current.db.all<Record<string, unknown>>(
        sql.raw(`SELECT * FROM ${table(scope)}`),
      )[0]?.common_directory,
      null,
    );
  });
}

await test('WAL 切换的即时 SQLITE_BUSY 可恢复，迁移不重放且连接等待配置保留', (t) => {
  const env = environment(t);
  // eslint-disable-next-line @typescript-eslint/unbound-method -- 注入时通过 call 明确绑定实际连接。
  const originalExec = DatabaseSync.prototype.exec;
  const busy = Object.assign(new Error('database is locked'), { errcode: 5 });
  let failures = 2;
  t.mock.method(
    DatabaseSync.prototype,
    'exec',
    function (this: DatabaseSync, source: string) {
      if (source === 'PRAGMA journal_mode = WAL' && failures-- > 0) throw busy;
      originalExec.call(this, source);
    },
  );
  const database = env.track(
    openDatabase({ ...env.options('global'), busyTimeoutMs: 100 }),
  );
  assert.deepEqual(database.db.all(sql`PRAGMA journal_mode`), [
    { journal_mode: 'wal' },
  ]);
  assert.deepEqual(database.db.all(sql`PRAGMA busy_timeout`), [
    { timeout: 100 },
  ]);
  assert.equal(
    history(database).length,
    readdirSync(join(released, 'global')).length,
  );
});
for (const scenario of [
  { name: '持续 busy 到期限', errcode: 5, timeout: 30 },
  { name: '零等待 busy', errcode: 5, timeout: 0 },
  { name: '非 busy 原始错误', errcode: 10, timeout: 100 },
]) {
  await test(`WAL 切换失败有界并保留原始原因：${scenario.name}`, (t) => {
    const env = environment(t);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- 注入时通过 call 明确绑定实际连接。
    const originalExec = DatabaseSync.prototype.exec;
    const failure = Object.assign(new Error(scenario.name), {
      errcode: scenario.errcode,
    });
    let attempts = 0;
    t.mock.method(
      DatabaseSync.prototype,
      'exec',
      function (this: DatabaseSync, source: string) {
        if (source === 'PRAGMA journal_mode = WAL') {
          attempts++;
          throw failure;
        }
        originalExec.call(this, source);
      },
    );
    const began = performance.now();
    assert.throws(
      () =>
        openDatabase({
          ...env.options('global'),
          busyTimeoutMs: scenario.timeout,
        }),
      (error: unknown) =>
        error instanceof StorageOperationError && error.cause === failure,
    );
    assert.ok(performance.now() - began < 500);
    if (scenario.errcode !== 5 || scenario.timeout === 0)
      assert.equal(attempts, 1);
  });
}

await test('global 阶段 2 旧库显式追加 3.1 迁移，保留运行、事件、配置和归属历史', (t) => {
  const env = environment(t);
  const options = env.options('global');
  const directories = migrationFixture(join(env.directory, 'previous-stage-2'));
  const names = readdirSync(directories.global).sort();
  const next = names.findIndex((name) => name.endsWith('_run_phases_context'));
  assert.ok(next >= 0);
  for (const name of names.slice(next))
    rmSync(join(directories.global, name), { recursive: true });
  const previous = createStorage(directories);
  const database = env.track(previous.openDatabase(options));
  seedLegacy(database);
  database.db.run(
    sql`INSERT INTO processes (run_id, kind, pid, start_marker, command, started_at) VALUES ('旧运行', 'host', 100, '旧标记', '旧宿主', '旧时间')`,
  );
  database.db.run(
    sql`INSERT INTO runs (run_id, project_id, workspace_path, host_process_id, workflow, status, created_at, started_at, ended_at) VALUES ('旧运行', '项目一', '/工作区', 1, 'project:prompt', 'success', '旧时间', '旧时间', '旧结束')`,
  );
  database.db.run(
    sql`INSERT INTO run_events (run_id, host_process_id, kind, workflow, status, recorded_at) VALUES ('旧运行', 1, 'finished', 'project:prompt', 'success', '旧结束')`,
  );
  database.db.run(
    sql`INSERT INTO configuration (key, value) VALUES ('defaults.model', '"旧配置"')`,
  );
  const tables = [
    'projects',
    'processes',
    'runs',
    'run_events',
    'configuration',
  ];
  const rows = tables.map((table) =>
    database.db.all(sql.raw(`SELECT * FROM ${table}`)),
  );
  const oldHistory = history(database);
  assert.throws(
    () => openDatabase(options),
    compatibleReason('upgrade-required'),
  );
  database.close();
  migrateDatabase(options);
  const current = env.track(openDatabase(options));
  assert.deepEqual(
    tables.map((table) => current.db.all(sql.raw(`SELECT * FROM ${table}`))),
    rows,
  );
  for (const table of [
    'run_contexts',
    'run_phases',
    'run_logs',
    'run_workspace_commands',
    'run_diagnostics',
  ])
    assert.deepEqual(current.db.all(sql.raw(`SELECT * FROM ${table}`)), []);
  assert.deepEqual(history(current).slice(0, oldHistory.length), oldHistory);
  assert.equal(history(current).length, names.length);
});

await test('global 3.1 旧库显式追加检查迁移，保留阶段、日志、诊断和运行历史', (t) => {
  const env = environment(t),
    options = env.options('global');
  const directories = migrationFixture(
    join(env.directory, 'previous-stage-3.1'),
  );
  const names = readdirSync(directories.global).sort();
  const next = names.findIndex((name) => name.endsWith('_quality_checks'));
  assert.ok(next >= 0);
  for (const name of names.slice(next))
    rmSync(join(directories.global, name), { recursive: true });
  const previous = createStorage(directories),
    database = env.track(previous.openDatabase(options));
  seedLegacy(database);
  database.db.run(
    sql`INSERT INTO processes (run_id, kind, pid, command, started_at) VALUES ('旧运行', 'host', 100, '旧宿主', '旧时间')`,
  );
  database.db.run(
    sql`INSERT INTO runs (run_id, project_id, workspace_path, host_process_id, workflow, status, created_at, started_at, ended_at) VALUES ('旧运行', '项目一', '/工作区', 1, 'project:prompt', 'success', '旧时间', '旧时间', '旧结束')`,
  );
  database.db.run(
    sql`INSERT INTO run_phases (run_id, host_process_id, sequence, info, status, started_at, ended_at, result) VALUES ('旧运行', 1, 1, '{}', 'success', '旧时间', '旧结束', '{"既有结果":true}')`,
  );
  database.db.run(
    sql`INSERT INTO run_logs (run_id, host_process_id, phase_id, payload, path, recorded_at) VALUES ('旧运行', 1, 1, '"既有日志"', '/本机资料/日志', '旧时间')`,
  );
  database.db.run(
    sql`INSERT INTO run_diagnostics (run_id, host_process_id, kind, location, error, recorded_at) VALUES ('旧运行', 1, 'cleanup', '结束', '"历史错误"', '旧时间')`,
  );
  const tables = [
    'projects',
    'processes',
    'runs',
    'run_phases',
    'run_logs',
    'run_diagnostics',
  ];
  const before = tables.map((table) =>
      database.db.all(sql.raw(`SELECT * FROM ${table}`)),
    ),
    oldHistory = history(database);
  assert.throws(
    () => openDatabase(options),
    compatibleReason('upgrade-required'),
  );
  assert.deepEqual(history(database), oldHistory);
  database.close();
  migrateDatabase(options);
  const current = env.track(openDatabase(options));
  assert.deepEqual(
    tables.map((table) => current.db.all(sql.raw(`SELECT * FROM ${table}`))),
    before,
  );
  assert.deepEqual(current.db.all(sql`SELECT * FROM quality_checks`), []);
  assert.deepEqual(current.db.all(sql`SELECT * FROM run_checks`), []);
  assert.deepEqual(history(current).slice(0, oldHistory.length), oldHistory);
  assert.equal(history(current).length, names.length);
});
