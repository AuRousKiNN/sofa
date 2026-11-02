import { dirname } from 'node:path';
import { backgroundStore } from './background.js';
import { HistoryQueryError, readLogBytes, validateLogRange } from './logs.js';
import {
  asc,
  desc,
  eq,
  isNull,
  count,
  and,
  gt,
  getTableColumns,
  sql,
} from 'drizzle-orm';
import { openReadOnlyDatabase } from './database.js';
import type { Storage } from './database.js';
import {
  runs,
  executions,
  stages,
  attempts,
  commands,
  events,
} from './schema.js';
export interface ProjectIdentity {
  kind: 'explicit' | 'checkout';
  id: string;
}
function json(value: string | null): unknown {
  return value === null ? null : JSON.parse(value);
}
/** 查询共享读取快照，不取得 SQLite 写事务。 */
export function createQueries(
  storage: Pick<Storage, 'db' | 'read'> & { hasProject?(): boolean },
  dataRoot: string,
) {
  const db = storage.db;
  function projectColumn() {
    return storage.hasProject?.() === false
      ? sql<string | null>`NULL`
      : sql<string | null>`${runs.project}`;
  }
  function runColumns() {
    return {
      ...getTableColumns(runs),
      project:
        storage.hasProject?.() === false
          ? sql<string | null>`NULL`.as('project')
          : runs.project,
    };
  }
  function activityRows(
    runId: string,
    input: {
      after: number;
      limit: number;
      attemptId?: string;
      recent?: boolean;
    },
  ) {
    return db
      .select({
        id: events.id,
        data: events.data,
        runId: stages.runId,
        stageId: stages.id,
        stage: stages.key,
        round: stages.round,
        attemptId: attempts.id,
        attempt: attempts.attempt,
        executionId: attempts.executionId,
      })
      .from(events)
      .innerJoin(attempts, eq(events.attemptId, attempts.id))
      .innerJoin(stages, eq(attempts.stageId, stages.id))
      .where(
        and(
          eq(stages.runId, runId),
          eq(events.visible, true),
          gt(events.id, input.after),
          input.attemptId === undefined
            ? undefined
            : eq(attempts.id, input.attemptId),
          input.recent ? eq(events.kind, 'tool') : undefined,
        ),
      )
      .orderBy(input.recent ? desc(events.id) : asc(events.id))
      .limit(input.limit)
      .all()
      .map(({ data, ...identity }) => {
        const value = json(data);
        if (!value || typeof value !== 'object' || Array.isArray(value))
          throw new Error('事件记录格式无效');
        return { ...Object.fromEntries(Object.entries(value)), ...identity };
      });
  }
  function readUsage(runId: string, workflow: string) {
    const rows = db
      .select({
        stageId: stages.id,
        round: stages.round,
        attemptId: attempts.id,
        executionId: attempts.executionId,
        attempt: attempts.attempt,
        result: attempts.result,
      })
      .from(stages)
      .innerJoin(attempts, eq(attempts.stageId, stages.id))
      .where(eq(stages.runId, runId))
      .orderBy(asc(attempts.startedAt), asc(attempts.attempt), asc(attempts.id))
      .all();
    const usageByAttempt = rows.flatMap(({ result, ...identity }) => {
      const record = json(result);
      if (
        !record ||
        typeof record !== 'object' ||
        !('role' in record) ||
        typeof record.role !== 'string' ||
        !('usage' in record)
      )
        return [];
      return [{ ...identity, role: record.role, usage: record.usage }];
    });
    // 同一阶段只呈现最新已保存的角色记录；历史尝试独立返回，不累加 token。
    const latest = new Map<string, (typeof usageByAttempt)[number]>();
    for (const record of usageByAttempt) {
      const previous = latest.get(record.stageId);
      if (!previous || record.attempt > previous.attempt)
        latest.set(record.stageId, record);
    }
    const usage =
      usageByAttempt.length === 0
        ? null
        : workflow === 'build' || workflow === 'plan-decompose'
          ? [...latest.values()].map(({ round, role, usage }) => ({
              round,
              role,
              usage,
            }))
          : ([...latest.values()].at(-1)?.usage ?? null);
    return { usage, usageByAttempt };
  }
  function attemptDetail(attempt: typeof attempts.$inferSelect) {
    return {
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
    };
  }
  function findAttempt(runId: string, attemptId: string) {
    const row = db
      .select({ attempt: attempts, stage: stages, execution: executions })
      .from(attempts)
      .innerJoin(stages, eq(attempts.stageId, stages.id))
      .innerJoin(executions, eq(attempts.executionId, executions.id))
      .where(and(eq(stages.runId, runId), eq(attempts.id, attemptId)))
      .get();
    if (!row)
      throw new HistoryQueryError(
        'attempt_not_found',
        `本运行中不存在尝试：${attemptId}`,
      );
    return row;
  }
  function detail(id: string) {
    return storage.read(() => {
      const run = db
        .select(runColumns())
        .from(runs)
        .where(eq(runs.id, id))
        .get();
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
        ...readUsage(run.id, run.workflow),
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
            .map(attemptDetail),
        })),
      };
    });
  }
  function logCommands(runId: string) {
    return storage.read(() => {
      if (
        !db.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).get()
      )
        throw new HistoryQueryError('run_not_found', `运行不存在：${runId}`);
      return db
        .select({
          id: commands.id,
          name: commands.name,
          stdout: commands.stdout,
          stderr: commands.stderr,
        })
        .from(commands)
        .innerJoin(attempts, eq(commands.attemptId, attempts.id))
        .innerJoin(stages, eq(attempts.stageId, stages.id))
        .where(eq(stages.runId, runId))
        .orderBy(
          asc(commands.startedAt),
          asc(commands.ordinal),
          asc(commands.id),
        )
        .all();
    });
  }
  return {
    list(checkout?: string) {
      return storage.read(() =>
        db
          .select(runColumns())
          .from(runs)
          .where(
            checkout === undefined ? undefined : eq(runs.checkout, checkout),
          )
          .orderBy(desc(runs.startedAt))
          .all()
          .map((row) => ({
            ...row,
            request: json(row.request),
            result: json(row.result),
          })),
      );
    },
    projects() {
      return storage.read(() => {
        const project = projectColumn();
        const rows = db
          .select({ project, checkout: runs.checkout, runCount: count() })
          .from(runs)
          .groupBy(project, runs.checkout)
          .orderBy(asc(project), asc(runs.checkout))
          .all();
        const projects = new Map<
          string,
          ProjectIdentity & {
            runCount: number;
            checkouts: { checkout: string; runCount: number }[];
          }
        >();
        for (const row of rows) {
          const identity: ProjectIdentity = {
            kind: row.project === null ? 'checkout' : 'explicit',
            id: row.project ?? row.checkout,
          };
          const key = JSON.stringify([identity.kind, identity.id]);
          let summary = projects.get(key);
          if (!summary) {
            summary = { ...identity, runCount: 0, checkouts: [] };
            projects.set(key, summary);
          }
          summary.runCount += row.runCount;
          summary.checkouts.push({
            checkout: row.checkout,
            runCount: row.runCount,
          });
        }
        return [...projects.values()];
      });
    },
    detail,
    background(runId: string, role: string) {
      if (!detail(runId))
        throw new HistoryQueryError('run_not_found', `运行不存在：${runId}`);
      return backgroundStore(dataRoot, runId, role).view();
    },
    logCommands,
    attempt(runId: string, attemptId: string) {
      return storage.read(() => {
        if (
          !db.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).get()
        )
          throw new HistoryQueryError('run_not_found', `运行不存在：${runId}`);
        const { attempt, stage, execution } = findAttempt(runId, attemptId);
        const base = db
          .select({ result: stages.result })
          .from(stages)
          .where(
            and(
              eq(stages.runId, runId),
              eq(stages.key, 'review-base'),
              eq(stages.round, 0),
            ),
          )
          .get();
        return {
          runId,
          stage: {
            id: stage.id,
            key: stage.key,
            round: stage.round,
            status: stage.status,
          },
          attempt: attemptDetail(attempt),
          execution: {
            ...execution,
            config: json(execution.config),
            cleanupErrors: json(execution.cleanupErrors),
          },
          reviewBase: json(base?.result ?? null),
        };
      });
    },
    readLog(
      runId: string,
      input: { command: string; stream: string; offset: number; limit: number },
    ) {
      const stream = validateLogRange(input);
      const command = logCommands(runId).find(
        (row) => row.id === input.command,
      );
      if (!command)
        throw new HistoryQueryError(
          'command_not_found',
          `本运行中不存在命令：${input.command}`,
        );
      return readLogBytes(
        dataRoot,
        runId,
        command[stream],
        input.offset,
        input.limit,
      );
    },
    events(
      runId: string,
      input: { after: number; limit: number; attemptId?: string },
    ) {
      return storage.read(() => {
        if (
          !db.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).get()
        )
          return null;
        if (input.attemptId !== undefined) findAttempt(runId, input.attemptId);
        const rows = activityRows(runId, { ...input, limit: input.limit + 1 });
        const page = rows.slice(0, input.limit);
        return {
          events: page,
          nextCursor: page.at(-1)?.id ?? input.after,
          hasMore: rows.length > input.limit,
        };
      });
    },
    page(input: {
      page: number;
      pageSize: number;
      checkout?: string;
      project?: ProjectIdentity;
    }) {
      return storage.read(() => {
        const project = projectColumn();
        const filter = and(
          input.checkout === undefined
            ? undefined
            : eq(runs.checkout, input.checkout),
          input.project === undefined
            ? undefined
            : input.project.kind === 'explicit'
              ? eq(project, input.project.id)
              : and(isNull(project), eq(runs.checkout, input.project.id)),
        );
        const total =
          db.select({ value: count() }).from(runs).where(filter).get()?.value ??
          0;
        const rows = db
          .select(runColumns())
          .from(runs)
          .where(filter)
          .orderBy(desc(runs.startedAt), desc(runs.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize)
          .all();
        return {
          page: input.page,
          pageSize: input.pageSize,
          total,
          runs: rows.map((run) => {
            const stageProgress = {
              total: 0,
              completed: 0,
              running: 0,
              interrupted: 0,
              pending: 0,
            };
            for (const row of db
              .select({ status: stages.status, value: count() })
              .from(stages)
              .where(eq(stages.runId, run.id))
              .groupBy(stages.status)
              .all()) {
              stageProgress[row.status] = row.value;
              stageProgress.total += row.value;
            }
            return {
              id: run.id,
              checkout: run.checkout,
              project: run.project,
              workflow: run.workflow,
              request: json(run.request),
              specification: run.specification,
              startedAt: run.startedAt,
              endedAt: run.endedAt,
              elapsedMs: Math.max(
                0,
                Date.parse(run.endedAt ?? new Date().toISOString()) -
                  Date.parse(run.startedAt),
              ),
              status: run.status,
              acceptance: run.acceptance,
              error: run.error,
              stageProgress,
              recentTools: activityRows(run.id, {
                after: 0,
                limit: 3,
                recent: true,
              }),
              ...readUsage(run.id, run.workflow),
            };
          }),
        };
      });
    },
  };
}
/** 观测端拥有独立的真正只读连接；不建库或初始化 schema。 */
export function openHistoryReader(path: string) {
  const storage = openReadOnlyDatabase(path);
  return { ...createQueries(storage, dirname(path)), close: storage.close };
}
export type HistoryReader = ReturnType<typeof openHistoryReader>;
