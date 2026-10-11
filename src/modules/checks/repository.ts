import { and, eq } from 'drizzle-orm';
import { qualityChecks } from '../storage/index.js';
import type { StorageDatabase, StorageExecutor } from '../storage/index.js';
import type { CheckRecord } from './types.js';
import { decode } from './values.js';

function record(row: typeof qualityChecks.$inferSelect): CheckRecord {
  const argv = decode(row.argv),
    cleanupErrors = decode(row.cleanupErrors);
  if (
    !Array.isArray(argv) ||
    !argv.every((arg: unknown) => typeof arg === 'string') ||
    !argv.length ||
    !argv[0]?.trim() ||
    argv.some((arg) => arg.includes('\0')) ||
    !Array.isArray(cleanupErrors)
  )
    throw new TypeError('已保存检查事实损坏');
  const durationSeconds = row.durationSeconds;
  if (
    durationSeconds !== null &&
    (!Number.isFinite(durationSeconds) || durationSeconds < 0)
  )
    throw new TypeError('已保存检查耗时损坏');
  const parsed = {
    ...row,
    argv,
    durationSeconds,
    cleanupErrors,
    processResult:
      row.processResult === null ? null : decode(row.processResult),
    error: row.error === null ? null : decode(row.error),
  };
  if (row.status === 'running') {
    if (row.endedAt !== null || durationSeconds !== null || row.logsComplete)
      throw new TypeError('运行中检查事实损坏');
    return {
      ...parsed,
      status: 'running',
      endedAt: null,
      durationSeconds: null,
      logsComplete: false,
    };
  }
  if (row.endedAt === null || durationSeconds === null)
    throw new TypeError('已结束检查事实损坏');
  return {
    ...parsed,
    status: row.status,
    endedAt: row.endedAt,
    durationSeconds,
  };
}
export function checkRepository(db: StorageExecutor) {
  return {
    begin(values: typeof qualityChecks.$inferInsert): CheckRecord {
      return record(db.insert(qualityChecks).values(values).returning().get());
    },
    complete(
      id: number,
      hostProcessId: number,
      values: Partial<typeof qualityChecks.$inferInsert>,
    ): void {
      const rows = db
        .update(qualityChecks)
        .set(values)
        .where(
          and(
            eq(qualityChecks.id, id),
            eq(qualityChecks.hostProcessId, hostProcessId),
            eq(qualityChecks.status, 'running'),
          ),
        )
        .returning()
        .all();
      if (rows.length !== 1) throw new Error('检查事实只能按原宿主完成一次');
    },
    get(id: number): CheckRecord | undefined {
      const row = db
        .select()
        .from(qualityChecks)
        .where(eq(qualityChecks.id, id))
        .get();
      return row && record(row);
    },
    list(runId: string, hostProcessId?: number): readonly CheckRecord[] {
      return db
        .select()
        .from(qualityChecks)
        .where(
          hostProcessId === undefined
            ? eq(qualityChecks.runId, runId)
            : and(
                eq(qualityChecks.runId, runId),
                eq(qualityChecks.hostProcessId, hostProcessId),
              ),
        )
        .orderBy(qualityChecks.id)
        .all()
        .map(record);
    },
  };
}
function repository(database: StorageDatabase) {
  if (database.scope !== 'global')
    throw new TypeError('检查事实使用全局数据库');
  return checkRepository(database.db);
}
/** 仅读取已存事实；不推断当前 OS 状态或交付验收。 */
export function getCheckRecord(database: StorageDatabase, id: number) {
  return repository(database).get(id);
}
export function listCheckRecords(
  database: StorageDatabase,
  runId: string,
  hostProcessId?: number,
) {
  return repository(database).list(runId, hostProcessId);
}
