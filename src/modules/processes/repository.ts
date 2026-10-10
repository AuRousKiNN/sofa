import { and, eq, isNull } from 'drizzle-orm';
import { processRecords } from '../storage/index.js';
import type { StorageDatabase } from '../storage/index.js';
import type { ProcessRecord } from './types.js';

export function processRepository(database: StorageDatabase) {
  if (database.scope !== 'global')
    throw new TypeError('进程记录使用全局数据库');
  return {
    register(
      record: Omit<ProcessRecord, 'id' | 'endedAt' | 'exitCode' | 'signal'>,
    ): ProcessRecord {
      return database.db
        .insert(processRecords)
        .values(record)
        .returning()
        .get();
    },
    ended(
      record: ProcessRecord,
      exitCode: number | null,
      signal: string | null,
    ): void {
      const saved = database.db
        .update(processRecords)
        .set({
          endedAt: new Date().toISOString(),
          exitCode,
          signal,
        })
        .where(
          and(
            eq(processRecords.id, record.id),
            eq(processRecords.runId, record.runId),
            record.hostProcessId === null
              ? isNull(processRecords.hostProcessId)
              : eq(processRecords.hostProcessId, record.hostProcessId),
            eq(processRecords.pid, record.pid),
            record.startMarker === null
              ? isNull(processRecords.startMarker)
              : eq(processRecords.startMarker, record.startMarker),
            eq(processRecords.command, record.command),
            isNull(processRecords.endedAt),
          ),
        )
        .returning({ id: processRecords.id })
        .all();
      if (saved.length !== 1)
        throw new Error(`进程结束记录归属不符或已被修改：${record.id}`);
    },
    records(runId: string): ProcessRecord[] {
      return database.db
        .select()
        .from(processRecords)
        .where(eq(processRecords.runId, runId))
        .orderBy(processRecords.id)
        .all();
    },
  };
}

/** 保存的历史供查询使用；缺少记录或 endedAt 均不构成 OS 退出证明。 */
export function listProcessRecords(
  database: StorageDatabase,
  runId: string,
): readonly ProcessRecord[] {
  return processRepository(database).records(runId);
}

/** 只读本次宿主记录；用于其他 Module 在共用事务中核对归属。 */
export function getHostProcessRecord(
  database: StorageDatabase,
  id: number,
): ProcessRecord | undefined {
  if (database.scope !== 'global')
    throw new TypeError('进程记录使用全局数据库');
  return database.db
    .select()
    .from(processRecords)
    .where(
      and(
        eq(processRecords.id, id),
        eq(processRecords.kind, 'host'),
        isNull(processRecords.hostProcessId),
      ),
    )
    .get();
}
