import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { schemaFile } from '../assets/index.js';
function catalog(client: DatabaseSync): string {
  return JSON.stringify(
    client
      .prepare(
        "SELECT type, name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name",
      )
      .all(),
  );
}
function expectedCatalog(version = 3): string {
  const reference = new DatabaseSync(':memory:');
  try {
    reference.exec(readFileSync(schemaFile(), 'utf8'));
    // v2 与 v3 仅差 runs.project；只接受这一已知历史模型。
    if (version === 2) reference.exec('ALTER TABLE runs DROP COLUMN project');
    return catalog(reference);
  } finally {
    reference.close();
  }
}
function closeAfterFailure(client: DatabaseSync, cause: unknown): never {
  try {
    client.close();
  } catch (cleanup) {
    throw new AggregateError([cause, cleanup], '数据库打开及关闭失败', {
      cause: cleanup,
    });
  }
  throw cause;
}
function rollback(client: DatabaseSync, cause: unknown): never {
  try {
    client.exec('ROLLBACK');
  } catch (cleanup) {
    throw new AggregateError([cause, cleanup], '事务及回滚失败', {
      cause: cleanup,
    });
  }
  throw cause;
}
function readSnapshot<T>(client: DatabaseSync, action: () => T): T {
  client.exec('BEGIN');
  try {
    const result = action();
    client.exec('COMMIT');
    return result;
  } catch (cause) {
    return rollback(client, cause);
  }
}
export function openReadOnlyDatabase(path: string) {
  const client = new DatabaseSync(path, { readOnly: true, timeout: 1000 });
  try {
    readSnapshot(client, () => {
      const version = client.prepare('PRAGMA user_version').get()?.user_version;
      if (
        (version !== 2 && version !== 3) ||
        catalog(client) !== expectedCatalog(version)
      )
        throw new Error(`数据库模型不兼容：${path}`);
    });
    return {
      db: drizzle({ client }),
      // 长期只读连接也应在写方升级后读取新归属；在查询快照内判定。
      hasProject: () =>
        client.prepare('PRAGMA user_version').get()?.user_version === 3,
      close: () => client.close(),
      read: <T>(action: () => T) => readSnapshot(client, action),
    };
  } catch (cause) {
    return closeAfterFailure(client, cause);
  }
}
/** 初始化空库或事务升级已知 v2；未知模型明确拒绝，不覆盖历史。 */
export function openDatabase(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const client = new DatabaseSync(path, { timeout: 5000 });
  try {
    client.exec('PRAGMA foreign_keys = ON');
    const sql = readFileSync(schemaFile(), 'utf8');
    const expected = expectedCatalog();
    const legacy = expectedCatalog(2);
    client.exec('BEGIN IMMEDIATE');
    try {
      if (catalog(client) === '[]') client.exec(sql);
      if (
        client.prepare('PRAGMA user_version').get()?.user_version === 2 &&
        catalog(client) === legacy
      )
        client.exec(
          'ALTER TABLE runs ADD COLUMN project TEXT; PRAGMA user_version = 3;',
        );
      if (
        catalog(client) !== expected ||
        client.prepare('PRAGMA user_version').get()?.user_version !== 3
      )
        throw new Error(
          `数据库模型不兼容：${path}；请保留旧库并为新模型准备空库`,
        );
      client.exec('COMMIT');
    } catch (cause) {
      rollback(client, cause);
    }
    const db = drizzle({ client });
    return {
      db,
      close: () => client.close(),
      read: <T>(action: () => T) => readSnapshot(client, action),
      transaction<T>(action: () => T): T {
        client.exec('BEGIN IMMEDIATE');
        try {
          const value = action();
          if (
            value !== null &&
            (typeof value === 'object' || typeof value === 'function') &&
            'then' in value
          )
            throw new Error('数据库事务必须同步完成');
          client.exec('COMMIT');
          return value;
        } catch (cause) {
          return rollback(client, cause);
        }
      },
    };
  } catch (cause) {
    return closeAfterFailure(client, cause);
  }
}
export type Storage = ReturnType<typeof openDatabase>;
