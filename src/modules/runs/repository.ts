import { factsRepository } from './facts-repository.js';
import { and, desc, eq } from 'drizzle-orm';
import { runs, runEvents } from '../storage/index.js';
import type { StorageExecutor } from '../storage/index.js';
import type {
  RunEvent,
  RunOutcome,
  RunRecord,
  StartRunOptions,
} from './types.js';

function runRecord(row: typeof runs.$inferSelect): RunRecord {
  if (row.status === 'running' && row.endedAt === null && row.reason === null)
    return { ...row, status: 'running', endedAt: null, reason: null };
  if (row.status === 'success' && row.endedAt !== null && row.reason === null)
    return { ...row, status: 'success', endedAt: row.endedAt, reason: null };
  if (
    (row.status === 'fail' || row.status === 'cancelled') &&
    row.endedAt !== null &&
    row.reason !== null &&
    row.reason.length > 0
  )
    return {
      ...row,
      status: row.status,
      endedAt: row.endedAt,
      reason: row.reason,
    };
  throw new Error(`运行状态损坏：${row.runId}`);
}

function runEvent(row: typeof runEvents.$inferSelect): RunEvent {
  if (row.kind === 'started' && row.status === 'running' && row.reason === null)
    return { ...row, kind: 'started', status: 'running', reason: null };
  if (
    row.kind === 'finished' &&
    row.status === 'success' &&
    row.reason === null
  )
    return { ...row, kind: 'finished', status: 'success', reason: null };
  if (
    row.kind === 'finished' &&
    (row.status === 'fail' || row.status === 'cancelled') &&
    row.reason !== null &&
    row.reason.length > 0
  )
    return { ...row, kind: 'finished', status: row.status, reason: row.reason };
  throw new Error(`运行事件损坏：${row.id}`);
}

export function runRepository(db: StorageExecutor) {
  return {
    get(runId: string): RunRecord | undefined {
      const row = db.select().from(runs).where(eq(runs.runId, runId)).get();
      return row && runRecord(row);
    },
    list(projectId?: string): readonly RunRecord[] {
      return db
        .select()
        .from(runs)
        .where(
          projectId === undefined ? undefined : eq(runs.projectId, projectId),
        )
        .orderBy(desc(runs.startedAt), runs.runId)
        .all()
        .map(runRecord);
    },
    hostUsed(hostProcessId: number): boolean {
      return (
        db
          .select({ id: runEvents.id })
          .from(runEvents)
          .where(eq(runEvents.hostProcessId, hostProcessId))
          .get() !== undefined
      );
    },
    start(
      options: StartRunOptions,
      previous: RunRecord | undefined,
    ): RunRecord {
      const now = new Date().toISOString();
      const current = {
        runId: options.host.runId,
        projectId: options.projectId,
        workspacePath: options.workspacePath,
        hostProcessId: options.host.id,
        workflow: options.workflow,
        status: 'running',
        createdAt: previous?.createdAt ?? now,
        startedAt: now,
        endedAt: null,
        reason: null,
      } as const;
      if (previous) {
        const changed = db
          .update(runs)
          .set(current)
          .where(
            and(
              eq(runs.runId, previous.runId),
              eq(runs.hostProcessId, previous.hostProcessId),
              eq(runs.status, previous.status),
            ),
          )
          .returning()
          .all();
        if (changed.length !== 1) throw new Error('运行复用时归属已改变');
      } else {
        db.insert(runs).values(current).run();
      }
      db.insert(runEvents)
        .values({
          runId: current.runId,
          hostProcessId: current.hostProcessId,
          workflow: current.workflow,
          kind: 'started',
          status: 'running',
          reason: null,
          recordedAt: now,
        })
        .run();
      if (options.context)
        factsRepository(db).saveContext(options.host, options.context);
      return current;
    },
    finish(current: RunRecord, outcome: RunOutcome): RunRecord {
      const endedAt = new Date().toISOString();
      const changed = db
        .update(runs)
        .set({ ...outcome, endedAt })
        .where(
          and(
            eq(runs.runId, current.runId),
            eq(runs.hostProcessId, current.hostProcessId),
            eq(runs.status, 'running'),
          ),
        )
        .returning()
        .all();
      const row = changed[0];
      if (changed.length !== 1 || !row) throw new Error('运行结束时归属已改变');
      db.insert(runEvents)
        .values({
          runId: current.runId,
          hostProcessId: current.hostProcessId,
          workflow: current.workflow,
          kind: 'finished',
          ...outcome,
          recordedAt: endedAt,
        })
        .run();
      return runRecord(row);
    },
    events(runId: string): RunEvent[] {
      return db
        .select()
        .from(runEvents)
        .where(eq(runEvents.runId, runId))
        .orderBy(runEvents.id)
        .all()
        .map(runEvent);
    },
  };
}
