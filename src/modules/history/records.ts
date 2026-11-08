import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { openDatabase } from './database.js';
import {
  runs,
  executions,
  stages,
  attempts,
  commands,
  events,
} from './schema.js';
import { createQueries } from './queries.js';
import { runCompletionStore } from './completion.js';
import { writeQualityEvidence } from './quality.js';
const now = () => new Date().toISOString();
export function errorDetails(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const parts = [error.message];
  if (error.cause !== undefined && error.cause !== error)
    parts.push(errorDetails(error.cause));
  if (error instanceof AggregateError)
    parts.push(...error.errors.map(errorDetails));
  return parts.join('；');
}
/** 完整更新由此边界维护；外部副作用在事务外执行。 */
export function openHistory(path: string) {
  const storage = openDatabase(path),
    db = storage.db;
  // 已验收 build 缺少成功收尾事实时，仅允许复用阶段并重试收尾。
  function resumeMode(runId: string): 'continue' | 'finalize' | null {
    const run = db.select().from(runs).where(eq(runs.id, runId)).get();
    if (!run) return null;
    if (
      run.workflow === 'build' &&
      (run.acceptance === 'passed' || run.acceptance === 'failed')
    ) {
      const acceptance = db
        .select()
        .from(stages)
        .where(
          and(
            eq(stages.runId, runId),
            eq(stages.key, 'acceptance'),
            eq(stages.status, 'completed'),
          ),
        )
        .get();
      const execution = db
        .select()
        .from(executions)
        .where(eq(executions.runId, runId))
        .orderBy(desc(executions.attempt))
        .get();
      if (acceptance && execution) {
        return runCompletionStore(dirname(path), runId).completed(execution.id)
          ? null
          : 'finalize';
      }
    }
    return run.status === 'completed' || run.acceptance === 'failed'
      ? null
      : 'continue';
  }
  return {
    ...createQueries(storage, dirname(path)),
    close: storage.close,
    resumeMode: (runId: string) => storage.read(() => resumeMode(runId)),
    qualityEvidence(runId: string, round: number): string {
      const record = storage.read(() => {
        const stage = db
          .select()
          .from(stages)
          .where(
            and(
              eq(stages.runId, runId),
              eq(stages.key, 'quality'),
              eq(stages.round, round),
            ),
          )
          .get();
        if (!stage || stage.status !== 'completed')
          throw new Error('质量证据需要已完成的检查阶段');
        const attempt = db
          .select()
          .from(attempts)
          .where(eq(attempts.stageId, stage.id))
          .orderBy(desc(attempts.attempt))
          .get();
        if (
          !attempt ||
          attempt.status !== 'completed' ||
          attempt.result !== stage.result ||
          attempt.result === null
        )
          throw new Error('质量证据缺少匹配的已完成尝试');
        const result: unknown = JSON.parse(attempt.result);
        return {
          runId,
          stageId: stage.id,
          round,
          attemptId: attempt.id,
          attempt: attempt.attempt,
          result,
          commands: db
            .select({
              id: commands.id,
              stdout: commands.stdout,
              stderr: commands.stderr,
            })
            .from(commands)
            .where(eq(commands.attemptId, attempt.id))
            .all(),
        };
      });
      return writeQualityEvidence(dirname(path), record);
    },
    recordEvent(
      attemptId: string,
      event: {
        identity: string;
        kind: string;
        visible: boolean;
        data: unknown;
      },
    ) {
      db.insert(events)
        .values({ ...event, attemptId, data: JSON.stringify(event.data) })
        .onConflictDoNothing()
        .run();
    },
    start(input: {
      runId: string;
      executionId: string;
      checkout: string;
      project?: string | null;
      workflow: string;
      request: unknown;
      config: unknown;
      specification: string | null;
    }) {
      storage.transaction(() => {
        db.insert(runs)
          .values({
            id: input.runId,
            workflow: input.workflow,
            specification: input.specification,
            request: JSON.stringify(input.request),
            checkout: input.checkout,
            project: input.project ?? null,
            startedAt: now(),
            status: 'running',
            acceptance: 'unknown',
          })
          .run();
        db.insert(executions)
          .values({
            id: input.executionId,
            runId: input.runId,
            attempt: 1,
            startedAt: now(),
            config: JSON.stringify(input.config),
            status: 'running',
            cleanupErrors: '[]',
          })
          .run();
      });
    },
    resume(input: { runId: string; executionId: string; config: unknown }) {
      storage.transaction(() => {
        if (!resumeMode(input.runId))
          throw new Error('运行已结束或修复额度耗尽，请创建新 run');
        const previous = db
          .select()
          .from(executions)
          .where(eq(executions.runId, input.runId))
          .orderBy(desc(executions.attempt))
          .get();
        db.insert(executions)
          .values({
            id: input.executionId,
            runId: input.runId,
            attempt: (previous?.attempt ?? 0) + 1,
            startedAt: now(),
            config: JSON.stringify(input.config),
            status: 'running',
            cleanupErrors: '[]',
          })
          .run();
        db.update(runs)
          .set({ status: 'running', endedAt: null, error: null })
          .where(eq(runs.id, input.runId))
          .run();
      });
    },
    beginStage(runId: string, executionId: string, key: string, round: number) {
      return storage.transaction(() => {
        let stage = db
          .select()
          .from(stages)
          .where(
            and(
              eq(stages.runId, runId),
              eq(stages.key, key),
              eq(stages.round, round),
            ),
          )
          .get();
        if (stage?.status === 'completed')
          throw new Error('已完成阶段应复用结果');
        if (!stage)
          stage = db
            .insert(stages)
            .values({ id: randomUUID(), runId, key, round, status: 'pending' })
            .returning()
            .get();
        const previous = db
          .select()
          .from(attempts)
          .where(eq(attempts.stageId, stage.id))
          .orderBy(desc(attempts.attempt))
          .get();
        const attemptId = randomUUID();
        db.insert(attempts)
          .values({
            id: attemptId,
            stageId: stage.id,
            executionId,
            attempt: (previous?.attempt ?? 0) + 1,
            startedAt: now(),
            status: 'running',
          })
          .run();
        db.update(stages)
          .set({ status: 'running' })
          .where(eq(stages.id, stage.id))
          .run();
        return {
          stageId: stage.id,
          attemptId,
          attempt: (previous?.attempt ?? 0) + 1,
        };
      });
    },
    recordAttempt(attemptId: string, result: unknown) {
      db.update(attempts)
        .set({ result: JSON.stringify(result) })
        .where(and(eq(attempts.id, attemptId), eq(attempts.status, 'running')))
        .run();
    },
    finishStage(
      stage: { stageId: string; attemptId: string },
      outcome:
        | { status: 'completed'; result: unknown }
        | { status: 'interrupted'; result: unknown; error: string },
      acceptance?: 'passed' | 'failed',
    ) {
      storage.transaction(() => {
        const result = JSON.stringify(outcome.result);
        if (acceptance) {
          const owner = db
            .select()
            .from(stages)
            .where(eq(stages.id, stage.stageId))
            .get();
          if (!owner) throw new Error('验收阶段不存在');
          db.update(runs)
            .set({ acceptance })
            .where(eq(runs.id, owner.runId))
            .run();
        }
        db.update(attempts)
          .set({
            status: outcome.status,
            result,
            endedAt: now(),
            error: outcome.status === 'interrupted' ? outcome.error : null,
          })
          .where(eq(attempts.id, stage.attemptId))
          .run();
        db.update(stages)
          .set({ status: outcome.status, result })
          .where(eq(stages.id, stage.stageId))
          .run();
      });
    },
    startCommand(input: {
      id: string;
      attemptId: string;
      ordinal: number;
      name: string;
      command: string;
      args: readonly string[];
      cwd: string;
      stdout: string;
      stderr: string;
    }) {
      db.insert(commands)
        .values({
          ...input,
          args: JSON.stringify(input.args),
          startedAt: now(),
        })
        .run();
    },
    finishCommand(id: string, result: unknown) {
      db.update(commands)
        .set({ result: JSON.stringify(result), endedAt: now() })
        .where(eq(commands.id, id))
        .run();
    },
    finish(input: {
      runId: string;
      executionId: string;
      status: 'completed' | 'interrupted';
      result: unknown;
      error: string | null;
      cleanupErrors: string[];
    }) {
      storage.transaction(() => {
        db.update(runs)
          .set({
            status: input.status,
            endedAt: now(),
            result: JSON.stringify(input.result),
            error: input.error,
          })
          .where(eq(runs.id, input.runId))
          .run();
        db.update(executions)
          .set({
            status: input.status,
            endedAt: now(),
            error: input.error,
            cleanupErrors: JSON.stringify(input.cleanupErrors),
          })
          .where(eq(executions.id, input.executionId))
          .run();
      });
    },
  };
}
export type History = ReturnType<typeof openHistory>;
