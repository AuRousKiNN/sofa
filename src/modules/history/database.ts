import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';
function catalog(client: DatabaseSync): string {
  return JSON.stringify(
    client
      .prepare(
        "SELECT type, name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name",
      )
      .all(),
  );
}
function expectedCatalog(): string {
  const reference = new DatabaseSync(':memory:');
  try {
    reference.exec(
      readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'),
    );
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
    if (
      catalog(client) !== expectedCatalog() ||
      client.prepare('PRAGMA user_version').get()?.user_version !== 2
    )
      throw new Error(`数据库模型不兼容：${path}`);
    return {
      db: drizzle({ client }),
      close: () => client.close(),
      read: <T>(action: () => T) => readSnapshot(client, action),
    };
  } catch (cause) {
    return closeAfterFailure(client, cause);
  }
}
/** 只初始化空库；旧库或未知 schema 明确拒绝，不覆盖历史。 */
export function openDatabase(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const client = new DatabaseSync(path, { timeout: 5000 });
  try {
    client.exec('PRAGMA foreign_keys = ON');
    const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
    const expected = expectedCatalog();
    client.exec('BEGIN IMMEDIATE');
    try {
      if (catalog(client) === '[]') client.exec(sql);
      if (
        catalog(client) !== expected ||
        client.prepare('PRAGMA user_version').get()?.user_version !== 2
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
