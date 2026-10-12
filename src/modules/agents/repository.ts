import { and, eq, isNull } from 'drizzle-orm';
import {
  agentCalls,
  agentTurns,
  agentOutputs,
  agentThreads,
} from '../storage/index.js';
import type { StorageDatabase, StorageExecutor } from '../storage/index.js';
import type { AgentRole, WorkflowValue } from '../../workflow-contract.js';
import type { AgentCallRecord, AgentThreadRecord } from './calls-types.js';
import type { CodexTurnResult, CodexEvent } from './types.js';
import { decode, encode, errorValue, object, output } from './values.js';
import { attribution, usage } from './usage.js';

function role(input: string): AgentRole {
  if (
    input !== 'planner' &&
    input !== 'decomposer' &&
    input !== 'builder' &&
    input !== 'scout' &&
    input !== 'reviewer' &&
    input !== 'documenter'
  )
    throw new TypeError('已保存角色损坏');
  return input;
}
function call(row: typeof agentCalls.$inferSelect): AgentCallRecord {
  const errors = decode(row.cleanupErrors);
  if (!Array.isArray(errors)) throw new TypeError('已保存调用收尾错误损坏');
  if ((row.status === 'running') !== (row.endedAt === null))
    throw new TypeError('已保存调用终态损坏');
  const parsed = row.output === null ? null : decode(row.output);
  if (parsed !== null) output(parsed);
  return {
    ...row,
    role: role(row.role),
    configuration: decode(row.configuration),
    output: parsed,
    error: row.error === null ? null : decode(row.error),
    cleanupErrors: errors,
  };
}
function thread(row: typeof agentThreads.$inferSelect): AgentThreadRecord {
  const baseline =
    row.usageBaseline === null ? null : decode(row.usageBaseline);
  usage(baseline);
  return { ...row, role: role(row.role), usageBaseline: baseline };
}
function turnResult(result: CodexTurnResult): WorkflowValue {
  return decode(
    encode({
      ...result,
      error: result.error
        ? { ...result.error, cause: errorValue(result.error.cause) }
        : null,
      interruption: result.interruption
        ? {
            ...result.interruption,
            cause: errorValue(result.interruption.cause),
          }
        : null,
      processes: result.processes.map((item) => ({
        ...item,
        errors: item.errors.map((error) => errorValue(error)),
      })),
      cleanupErrors: result.cleanupErrors.map((error) => errorValue(error)),
    }),
  );
}
export function agentRepository(db: StorageExecutor) {
  function owned(callId: number) {
    const row = db
      .select()
      .from(agentCalls)
      .where(and(eq(agentCalls.id, callId), eq(agentCalls.status, 'running')))
      .get();
    if (!row) throw new Error('角色调用已结束或不存在');
    return row;
  }
  function updateMapping(
    callId: number,
    values: Partial<typeof agentThreads.$inferInsert>,
  ) {
    const changed = db
      .update(agentThreads)
      .set({ ...values, updatedAt: new Date().toISOString() })
      .where(
        and(eq(agentThreads.callId, callId), eq(agentThreads.state, 'active')),
      )
      .returning()
      .all();
    if (changed.length !== 1) throw new Error('thread 映射归属已改变或已关闭');
  }
  return {
    begin(values: typeof agentCalls.$inferInsert) {
      return call(db.insert(agentCalls).values(values).returning().get());
    },
    directory(id: number, directory: string) {
      owned(id);
      db.update(agentCalls)
        .set({ directory })
        .where(eq(agentCalls.id, id))
        .run();
    },
    claim(record: AgentCallRecord, compatibility: string) {
      const prior = db
        .select()
        .from(agentThreads)
        .where(
          and(
            eq(agentThreads.runId, record.runId),
            eq(agentThreads.role, record.role),
          ),
        )
        .get();
      if (prior) {
        if (
          prior.state !== 'idle' ||
          !prior.threadId ||
          !prior.executablePath ||
          !prior.runtimeVersion ||
          prior.projectId !== record.projectId ||
          prior.workspacePath !== record.workspacePath ||
          prior.compatibility !== compatibility
        )
          throw new Error(
            '已保存 thread 不是 idle 或身份、项目、角色、模型、配置不兼容',
          );
        db.update(agentThreads)
          .set({
            state: 'active',
            callId: record.id,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(agentThreads.id, prior.id))
          .run();
        return thread(prior);
      }
      db.insert(agentThreads)
        .values({
          runId: record.runId,
          role: record.role,
          projectId: record.projectId,
          workspacePath: record.workspacePath,
          compatibility,
          callId: record.id,
          state: 'active',
          updatedAt: new Date().toISOString(),
        })
        .run();
      return undefined;
    },
    beginTurn(values: typeof agentTurns.$inferInsert) {
      owned(values.callId);
      return db.insert(agentTurns).values(values).returning().get();
    },
    observeTurn(callId: number, id: number, event: CodexEvent) {
      owned(callId);
      // 运行中保存最近可见事件；完整序列及用量归属在 turn 退出时一次保存。
      db.update(agentTurns)
        .set({ result: encode({ status: 'running', events: [event] }) })
        .where(
          and(
            eq(agentTurns.id, id),
            eq(agentTurns.callId, callId),
            isNull(agentTurns.endedAt),
          ),
        )
        .run();
    },
    saveTurn(callId: number, id: number, result: CodexTurnResult) {
      owned(callId);
      const mapped = db
        .select()
        .from(agentThreads)
        .where(eq(agentThreads.callId, callId))
        .get();
      const baseline =
        mapped?.threadId === result.threadId && mapped.usageBaseline
          ? usage(decode(mapped.usageBaseline))
          : null;
      const attributed = attribution(result, baseline);
      const changed = db
        .update(agentTurns)
        .set({
          endedAt: new Date().toISOString(),
          result: encode({
            ...object(turnResult(result)),
            attributedUsage: attributed.usage,
            usageSource: attributed.source,
          }),
        })
        .where(
          and(
            eq(agentTurns.id, id),
            eq(agentTurns.callId, callId),
            isNull(agentTurns.endedAt),
          ),
        )
        .returning()
        .all();
      if (changed.length !== 1) throw new Error('turn 结果只能保存一次');
      updateMapping(callId, {
        threadId: result.threadId ?? undefined,
        lastTurnId: result.turnId,
        executablePath: result.runtime.executablePath,
        runtimeVersion: result.runtime.version,
        usageBaseline: result.cumulativeUsage
          ? encode(result.cumulativeUsage)
          : null,
      });
    },
    saveOutput(values: typeof agentOutputs.$inferInsert) {
      owned(values.callId);
      db.insert(agentOutputs).values(values).run();
    },
    logs(callId: number, id: number) {
      owned(callId);
      db.update(agentTurns)
        .set({ logsComplete: true })
        .where(and(eq(agentTurns.callId, callId), eq(agentTurns.id, id)))
        .run();
    },
    complete(
      id: number,
      values: Partial<typeof agentCalls.$inferInsert>,
      mappingState: 'idle' | 'failed',
    ) {
      owned(id);
      updateMapping(id, { state: mappingState });
      db.update(agentCalls)
        .set({ ...values, endedAt: new Date().toISOString() })
        .where(eq(agentCalls.id, id))
        .run();
    },
    get(id: number) {
      const row = db
        .select()
        .from(agentCalls)
        .where(eq(agentCalls.id, id))
        .get();
      return row && call(row);
    },
    list(runId: string, hostProcessId?: number) {
      return db
        .select()
        .from(agentCalls)
        .where(
          hostProcessId === undefined
            ? eq(agentCalls.runId, runId)
            : and(
                eq(agentCalls.runId, runId),
                eq(agentCalls.hostProcessId, hostProcessId),
              ),
        )
        .orderBy(agentCalls.id)
        .all()
        .map(call);
    },
    turns(callId: number) {
      return db
        .select()
        .from(agentTurns)
        .where(eq(agentTurns.callId, callId))
        .orderBy(agentTurns.sequence)
        .all()
        .map((row) => ({
          ...row,
          result: row.result === null ? null : decode(row.result),
        }));
    },
    outputs(callId: number) {
      return db
        .select()
        .from(agentOutputs)
        .where(eq(agentOutputs.callId, callId))
        .orderBy(agentOutputs.id)
        .all()
        .map((row) => ({
          ...row,
          output: row.output === null ? null : decode(row.output),
          error: row.error === null ? null : decode(row.error),
          gates: decode(row.gates),
        }));
    },
    threads(runId: string) {
      return db
        .select()
        .from(agentThreads)
        .where(eq(agentThreads.runId, runId))
        .orderBy(agentThreads.id)
        .all()
        .map(thread);
    },
  };
}
function repository(database: StorageDatabase) {
  if (database.scope !== 'global')
    throw new TypeError('角色事实使用全局数据库');
  return agentRepository(database.db);
}
export function getAgentCall(database: StorageDatabase, id: number) {
  return repository(database).get(id);
}
export function listAgentCalls(
  database: StorageDatabase,
  runId: string,
  hostProcessId?: number,
) {
  return repository(database).list(runId, hostProcessId);
}
export function listAgentTurns(database: StorageDatabase, callId: number) {
  return repository(database).turns(callId);
}
export function listAgentOutputs(database: StorageDatabase, callId: number) {
  return repository(database).outputs(callId);
}
export function listAgentThreads(database: StorageDatabase, runId: string) {
  return repository(database).threads(runId);
}
