import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq } from 'drizzle-orm';
import { openDatabase } from './database.js';
import { runs, executions, stages, attempts, commands } from './schema.js';
const now = () => new Date().toISOString();
function usage(result: unknown): unknown {
  if (
    result &&
    typeof result === 'object' &&
    'agents' in result &&
    Array.isArray(result.agents)
  )
    return result.agents.map((entry: unknown) => {
      if (
        !entry ||
        typeof entry !== 'object' ||
        !('round' in entry) ||
        !('record' in entry)
      )
        return null;
      const record = entry.record;
      if (
        !record ||
        typeof record !== 'object' ||
        !('role' in record) ||
        !('usage' in record)
      )
        return null;
      return { round: entry.round, role: record.role, usage: record.usage };
    });
  if (result && typeof result === 'object' && 'agent' in result) {
    const agent = result.agent;
    if (agent && typeof agent === 'object' && 'usage' in agent)
      return agent.usage;
  }
  return null;
}
function json(value: string | null): unknown {
  return value === null ? null : JSON.parse(value);
}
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
  function detail(id: string) {
    return storage.transaction(() => {
      const run = db.select().from(runs).where(eq(runs.id, id)).get();
      if (!run) return null;
      const stageRows = db
        .select()
        .from(stages)
        .where(eq(stages.runId, id))
        .all();
      return {
        ...run,
        request: json(run.request),
        result: json(run.result),
        usage: usage(json(run.result)),
        observation:
          run.status === 'running'
            ? '未确认结束；此状态不证明宿主仍存活'
            : run.status,
        executions: db
          .select()
          .from(executions)
          .where(eq(executions.runId, id))
          .orderBy(asc(executions.attempt))
          .all()
          .map((row) => ({
            ...row,
            config: json(row.config),
            cleanupErrors: json(row.cleanupErrors),
          })),
        stages: stageRows.map((stage) => ({
          ...stage,
          result: json(stage.result),
          attempts: db
            .select()
            .from(attempts)
            .where(eq(attempts.stageId, stage.id))
            .orderBy(asc(attempts.attempt))
            .all()
            .map((attempt) => ({
              ...attempt,
              result: json(attempt.result),
              commands: db
                .select()
                .from(commands)
                .where(eq(commands.attemptId, attempt.id))
                .orderBy(asc(commands.ordinal))
                .all()
                .map((command) => ({
                  ...command,
                  args: json(command.args),
                  result: json(command.result),
                })),
            })),
        })),
      };
    });
  }
  return {
    close: storage.close,
    start(input: {
      runId: string;
      executionId: string;
      checkout: string;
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
        const run = db
          .select()
          .from(runs)
          .where(eq(runs.id, input.runId))
          .get();
        if (!run || run.status === 'completed' || run.acceptance === 'failed')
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
        // 独立 quality 不产生实现验收事实，检查是否通过保存在业务 result。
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
    list(checkout?: string) {
      return db
        .select()
        .from(runs)
        .where(checkout === undefined ? undefined : eq(runs.checkout, checkout))
        .orderBy(desc(runs.startedAt))
        .all()
        .map((row) => ({
          ...row,
          request: json(row.request),
          result: json(row.result),
        }));
    },
    detail,
  };
}
export type History = ReturnType<typeof openHistory>;
