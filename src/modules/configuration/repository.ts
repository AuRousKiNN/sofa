import { eq } from 'drizzle-orm';
import {
  configurationInitialization,
  globalConfiguration,
  projectConfiguration,
} from '../storage/index.js';
import type { StorageDatabase, StorageExecutor } from '../storage/index.js';
import { ConfigurationError } from './types.js';
import type { ConfigurationValue } from './types.js';
import { flatten } from './schema.js';

function repository(database: StorageDatabase, db: StorageExecutor) {
  const table =
    database.scope === 'global' ? globalConfiguration : projectConfiguration;
  return {
    read(): Map<string, ConfigurationValue> {
      const result = new Map<string, ConfigurationValue>();
      for (const row of db.select().from(table).all()) {
        let value: unknown;
        try {
          value = JSON.parse(row.value);
        } catch (cause) {
          throw new ConfigurationError(row.key, '持久化 JSON 损坏', { cause });
        }
        const parsed = flatten(row.key, value);
        if (parsed.size !== 1 || !parsed.has(row.key))
          throw new ConfigurationError(row.key, '持久化记录必须是叶字段');
        for (const [key, field] of parsed) result.set(key, field);
      }
      return result;
    },
    write(values: ReadonlyMap<string, ConfigurationValue>): void {
      for (const [key, value] of values)
        db.insert(table)
          .values({ key, value: JSON.stringify(value) })
          .onConflictDoUpdate({
            target: table.key,
            set: { value: JSON.stringify(value) },
          })
          .run();
    },
    unset(key: string): void {
      // 先读出精确子项，避免 SQL LIKE 将配置键中的 _ 解释成通配符。
      for (const row of db.select({ key: table.key }).from(table).all())
        if (row.key === key || row.key.startsWith(`${key}.`))
          db.delete(table).where(eq(table.key, row.key)).run();
    },
  };
}
export function initializeConfiguration(
  database: StorageDatabase,
  initial: ReadonlyMap<string, ConfigurationValue>,
): void {
  if (database.scope !== 'global')
    throw new TypeError('初始配置只能保存到全局库');
  database.transaction((db) => {
    if (db.select().from(configurationInitialization).get()) return;
    const repo = repository(database, db);
    if (repo.read().size !== 0)
      throw new ConfigurationError('', '缺少初始化标记但已有配置，拒绝覆盖');
    repo.write(initial);
    db.insert(configurationInitialization).values({ singleton: 1 }).run();
  });
}
export function readConfiguration(
  database: StorageDatabase,
): Map<string, ConfigurationValue> {
  return repository(database, database.db).read();
}
export function mutateConfiguration(
  database: StorageDatabase,
  action: (repo: ReturnType<typeof repository>) => void,
): void {
  database.transaction((db) => action(repository(database, db)));
}
