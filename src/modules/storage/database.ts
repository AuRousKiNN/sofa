import {
  closeSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { MigrationMeta } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-sqlite';
import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';

export type DatabaseScope = 'global' | 'project';

export interface DatabaseOptions {
  readonly scope: DatabaseScope;
  /** 调用者按全局目录或主工作区解析的绝对路径。 */
  readonly path: string;
  /** SQLite 取得写锁的有界等待，默认 1000ms。 */
  readonly busyTimeoutMs?: number;
  /** false 只打开已有 SOFA 库；不创建路径或初始化未知空库。 */
  readonly create?: boolean;
}

// 所属 Module 的 repository 共用此执行器；不暴露连接生命周期或嵌套事务。
export type StorageExecutor = Pick<
  NodeSQLiteDatabase,
  'select' | 'insert' | 'update' | 'delete' | 'run' | 'get' | 'all'
>;

export interface StorageDatabase {
  readonly path: string;
  readonly scope: DatabaseScope;
  readonly db: StorageExecutor;
  /** 当前连接是否处于短事务；用于校验跨 Module 共用的执行器。 */
  readonly inTransaction: boolean;
  /** BEGIN IMMEDIATE；只接受同步数据库操作，禁止 I/O、Promise 和嵌套调用。 */
  transaction<T>(
    this: void,
    action: (
      db: StorageExecutor,
    ) => T & (T extends PromiseLike<unknown> ? never : unknown),
  ): T;
  /** 幂等关闭；调用者须先等待正在执行的操作。 */
  close(): void;
}

export interface BackupOptions {
  readonly path: string;
  readonly destination: string;
}

export type CompatibilityReason =
  | 'unrecognized'
  | 'upgrade-required'
  | 'newer'
  | 'history-mismatch'
  | 'schema-mismatch';

export class SchemaCompatibilityError extends Error {
  constructor(
    readonly path: string,
    readonly scope: DatabaseScope,
    readonly reason: CompatibilityReason,
    options?: ErrorOptions,
  ) {
    super(
      `数据库 schema 不兼容（${scope}, ${reason}）：${path}。请通过 SOFA skill 核查、备份并维护；普通启动不会升级已有库。`,
      options,
    );
    this.name = 'SchemaCompatibilityError';
  }
}

export class StorageOperationError extends Error {
  constructor(
    readonly operation: 'open' | 'migrate' | 'backup',
    readonly path: string,
    cause: unknown,
  ) {
    super(`数据库 ${operation} 失败：${path}`, { cause });
    this.name = 'StorageOperationError';
  }
}

const historySql = `CREATE TABLE __drizzle_migrations (
  id INTEGER PRIMARY KEY,
  hash text NOT NULL,
  created_at numeric,
  name text,
  applied_at TEXT
)`;

function absolutePath(path: string): void {
  if (!isAbsolute(path))
    throw new TypeError(`数据库路径必须是绝对路径：${path}`);
}

function timeout(options: DatabaseOptions): number {
  const value = options.busyTimeoutMs ?? 1000;
  if (!Number.isInteger(value) || value < 0 || value > 60_000) {
    throw new RangeError('busyTimeoutMs 必须是 0–60000 的整数');
  }
  return value;
}

function catalog(client: DatabaseSync) {
  return client
    .prepare(
      `SELECT type, name, tbl_name, sql FROM sqlite_schema
       WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name`,
    )
    .all()
    .map((row) => ({ ...row }));
}

function withClosedConnection<T>(client: DatabaseSync, action: () => T): T {
  try {
    const result = action();
    client.close();
    return result;
  } catch (cause) {
    if (client.isOpen) closeAfterFailure(client, cause);
    throw cause;
  }
}

function expectedCatalog(migrations: readonly MigrationMeta[]) {
  const reference = new DatabaseSync(':memory:');
  return withClosedConnection(reference, () => {
    reference.exec(historySql);
    for (const migration of migrations) {
      for (const statement of migration.sql) reference.exec(statement);
    }
    return catalog(reference);
  });
}

function inspect(
  client: DatabaseSync,
  options: DatabaseOptions,
  migrations: readonly MigrationMeta[],
): number {
  const fail = (reason: CompatibilityReason, cause?: unknown): never => {
    throw new SchemaCompatibilityError(options.path, options.scope, reason, {
      cause,
    });
  };
  let history;
  try {
    history = client
      .prepare(
        'SELECT id, hash, created_at, name FROM __drizzle_migrations ORDER BY id',
      )
      .all();
  } catch (cause) {
    return fail('unrecognized', cause);
  }
  // 先核对共同前缀，避免错用库类型被更多迁移误判为更新版本。
  for (
    let index = 0;
    index < Math.min(history.length, migrations.length);
    index++
  ) {
    const entry = history[index];
    const migration = migrations[index];
    if (
      !entry ||
      !migration ||
      entry.id !== index + 1 ||
      entry.hash !== migration.hash ||
      entry.created_at !== migration.folderMillis ||
      entry.name !== migration.name
    ) {
      return fail('history-mismatch');
    }
  }
  if (history.length > migrations.length) return fail('newer');
  const expected = expectedCatalog(migrations.slice(0, history.length));
  if (JSON.stringify(catalog(client)) !== JSON.stringify(expected)) {
    return fail('schema-mismatch');
  }
  return history.length;
}

function immediate<T>(client: DatabaseSync, action: () => T): T {
  if (client.isTransaction) throw new Error('storage 不允许嵌套短事务');
  client.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    if (
      result !== null &&
      (typeof result === 'object' || typeof result === 'function') &&
      'then' in result
    ) {
      throw new TypeError('storage 短事务回调必须同步完成，不能返回 Promise');
    }
    client.exec('COMMIT');
    return result;
  } catch (cause) {
    try {
      client.exec('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([cause, rollbackError], '短事务失败且回滚失败', {
        cause: rollbackError,
      });
    }
    throw cause;
  }
}

function apply(
  client: DatabaseSync,
  migrations: readonly MigrationMeta[],
  start: number,
): void {
  const insert = client.prepare(
    'INSERT INTO __drizzle_migrations (hash, created_at, name, applied_at) VALUES (?, ?, ?, ?)',
  );
  for (const migration of migrations.slice(start)) {
    for (const statement of migration.sql) client.exec(statement);
    insert.run(
      migration.hash,
      migration.folderMillis,
      migration.name,
      new Date().toISOString(),
    );
  }
}

/** WAL 转换的锁升级可能跳过 SQLite busy handler；仅重试此幂等操作。
 * 每次原生等待使用剩余预算，最终恢复连接设置，不重放 schema 或业务事务。 */
function enableWal(client: DatabaseSync, busyTimeout: number): void {
  const deadline = performance.now() + busyTimeout;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const remaining = Math.max(0, Math.ceil(deadline - performance.now()));
    client.exec(`PRAGMA busy_timeout = ${remaining}`);
    try {
      client.exec('PRAGMA journal_mode = WAL');
    } catch (cause) {
      if (
        !(
          cause instanceof Error &&
          'errcode' in cause &&
          typeof cause.errcode === 'number' &&
          (cause.errcode & 0xff) === 5
        ) ||
        performance.now() >= deadline
      )
        throw cause;
      Atomics.wait(pause, 0, 0, Math.min(10, deadline - performance.now()));
      continue;
    }
    // 失败由 openDatabase 关闭连接；成功时恢复调用者的后续事务等待配置。
    client.exec(`PRAGMA busy_timeout = ${busyTimeout}`);
    return;
  }
}

function closeAfterFailure(client: DatabaseSync, cause: unknown): never {
  try {
    client.close();
  } catch (closeError) {
    throw new AggregateError([cause, closeError], '数据库操作失败且关闭失败', {
      cause: closeError,
    });
  }
  throw cause;
}

/** 内部测试 seam；生产入口只使用随包发布的迁移，不接受任意迁移来源。 */
export function createStorage(
  directories: Readonly<Record<DatabaseScope, string>>,
) {
  function migrationsFor(scope: DatabaseScope): MigrationMeta[] {
    const migrations = readMigrationFiles({
      migrationsFolder: directories[scope],
    });
    if (migrations.length === 0) throw new Error(`缺少 ${scope} 已发布迁移`);
    return migrations;
  }

  function openDatabase(options: DatabaseOptions): StorageDatabase {
    absolutePath(options.path);
    const busyTimeout = timeout(options);
    let client: DatabaseSync | undefined;
    try {
      const migrations = migrationsFor(options.scope);
      if (options.create === false) statSync(options.path);
      else mkdirSync(dirname(options.path), { recursive: true });
      client = new DatabaseSync(options.path, { timeout: busyTimeout });
      client.exec('PRAGMA foreign_keys = ON');
      const connection = client;
      // 写锁内重新核对，两个首次打开者不能重复初始化或看到半份 schema。
      immediate(connection, () => {
        if (catalog(connection).length === 0) {
          if (options.create === false)
            throw new SchemaCompatibilityError(
              options.path,
              options.scope,
              'unrecognized',
            );
          connection.exec(historySql);
          apply(connection, migrations, 0);
        }
        if (inspect(connection, options, migrations) !== migrations.length) {
          throw new SchemaCompatibilityError(
            options.path,
            options.scope,
            'upgrade-required',
          );
        }
      });
      enableWal(connection, busyTimeout);
      const db: StorageExecutor = drizzle({ client: connection });
      return {
        path: options.path,
        scope: options.scope,
        db,
        get inTransaction() {
          return connection.isOpen && connection.isTransaction;
        },
        transaction: (action) => immediate(connection, () => action(db)),
        close: () => {
          if (!connection.isOpen) return;
          if (connection.isTransaction)
            throw new Error('不能在短事务中关闭数据库');
          connection.close();
        },
      };
    } catch (cause) {
      const error =
        cause instanceof SchemaCompatibilityError
          ? cause
          : new StorageOperationError('open', options.path, cause);
      if (client) closeAfterFailure(client, error);
      throw error;
    }
  }

  /** 显式维护入口。调用者先核查现场、停止其他 SOFA 操作并备份。 */
  function migrateDatabase(options: DatabaseOptions): void {
    absolutePath(options.path);
    const busyTimeout = timeout(options);
    let client: DatabaseSync | undefined;
    try {
      // 维护不创建缺失库，也不把未知空库当成可升级的 SOFA 库。
      statSync(options.path);
      const migrations = migrationsFor(options.scope);
      client = new DatabaseSync(options.path, { timeout: busyTimeout });
      client.exec('PRAGMA foreign_keys = ON');
      const connection = client;
      immediate(connection, () => {
        const applied = inspect(connection, options, migrations);
        apply(connection, migrations, applied);
        inspect(connection, options, migrations);
      });
      connection.close();
    } catch (cause) {
      const error =
        cause instanceof SchemaCompatibilityError
          ? cause
          : new StorageOperationError('migrate', options.path, cause);
      if (client?.isOpen) closeAfterFailure(client, error);
      throw error;
    }
  }

  return { openDatabase, migrateDatabase };
}

const storage = createStorage({
  global: fileURLToPath(new URL('./migrations/global/', import.meta.url)),
  project: fileURLToPath(new URL('./migrations/project/', import.meta.url)),
});

export const openDatabase = storage.openDatabase;
export const migrateDatabase = storage.migrateDatabase;

/** 可备份不兼容的旧库；源库只读打开，成功后返回新的绝对路径。 */
export async function backupDatabase(options: BackupOptions): Promise<string> {
  absolutePath(options.path);
  absolutePath(options.destination);
  let source: DatabaseSync | undefined;
  let reserved = false;
  try {
    const sourcePath = realpathSync(options.path);
    source = new DatabaseSync(sourcePath, { readOnly: true });
    mkdirSync(dirname(options.destination), { recursive: true });
    // wx 同时拒绝已有文件、符号链接、硬链接和源库自身，绝不覆盖备份。
    const file = openSync(options.destination, 'wx', 0o600);
    reserved = true;
    closeSync(file);
    await backup(source, options.destination);
    const copy = new DatabaseSync(options.destination);
    withClosedConnection(copy, () => {
      // 备份作为独立单文件保存，不依赖目标目录中的 WAL sidecar。
      copy.exec('PRAGMA journal_mode = DELETE');
      const result = copy.prepare('PRAGMA quick_check').all();
      if (result.length !== 1 || result[0]?.quick_check !== 'ok') {
        throw new Error('备份 SQLite 完整性检查失败');
      }
    });
    source.close();
    return options.destination;
  } catch (cause) {
    const errors: unknown[] = [cause];
    if (source?.isOpen) {
      try {
        source.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (reserved) {
      try {
        rmSync(options.destination);
      } catch (error) {
        errors.push(error);
      }
    }
    throw new StorageOperationError(
      'backup',
      options.path,
      errors.length === 1
        ? cause
        : new AggregateError(errors, '备份及收尾失败', { cause }),
    );
  }
}
