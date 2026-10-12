import { and, desc, eq } from 'drizzle-orm';
import {
  runs,
  runContexts,
  runPhases,
  runLogs,
  runWorkspaceCommands,
  runDiagnostics,
  runChecks,
  runAgentCalls,
} from '../storage/index.js';
import type { StorageExecutor } from '../storage/index.js';
import type { ProcessRecord } from '../processes/index.js';
import type { PhaseInfo } from '../../workflow-contract.js';
import type {
  RunSavedContext,
  RunContextRecord,
  RunPhaseRecord,
  RunLogRecord,
  RunWorkspaceCommandRecord,
  RunDiagnostic,
} from './records.js';
import type { CheckRecord } from '../checks/index.js';
import type { AgentCallRecord } from '../agents/index.js';
import { decode, encode, object, phaseInfo, string } from './values.js';

function savedContext(json: string): RunSavedContext {
  const row = object(decode(json));
  const access = row.workspaceAccess;
  if (access !== 'read' && access !== 'write')
    throw new TypeError('已保存访问声明损坏');
  if (
    row.configuration === undefined ||
    row.input === undefined ||
    row.workspacePlan === undefined
  )
    throw new TypeError('已保存上下文损坏');
  if (
    row.cancelGraceMs !== undefined &&
    (typeof row.cancelGraceMs !== 'number' ||
      !Number.isInteger(row.cancelGraceMs) ||
      row.cancelGraceMs < 0 ||
      row.cancelGraceMs > 60_000)
  )
    throw new TypeError('已保存取消宽限损坏');
  let recovery: RunSavedContext['recovery'];
  if (row.recovery !== undefined) {
    const saved = object(row.recovery);
    if (saved.mode !== 'resume' && saved.mode !== 'retry')
      throw new TypeError('已保存恢复模式损坏');
    recovery = {
      sourceRunId: string(saved.sourceRunId),
      mode: saved.mode,
      ...(saved.sourceError === undefined
        ? {}
        : {
            sourceError:
              saved.sourceError === null ? null : string(saved.sourceError),
          }),
    };
  }
  return Object.freeze({
    ...(recovery ? { recovery } : {}),
    ...(typeof row.cancelGraceMs === 'number'
      ? { cancelGraceMs: row.cancelGraceMs }
      : {}),
    startupDirectory: string(row.startupDirectory),
    mainWorkspacePath: string(row.mainWorkspacePath),
    installationPath: string(row.installationPath),
    workspacePath: string(row.workspacePath),
    dataPath: string(row.dataPath),
    workflowPath: string(row.workflowPath),
    workspaceAccess: access,
    configuration: row.configuration,
    input: row.input,
    workspacePlan: row.workspacePlan,
  });
}
function phaseRecord(row: typeof runPhases.$inferSelect): RunPhaseRecord {
  const identity = { ...row, info: phaseInfo(decode(row.info)) };
  if (
    row.status === 'running' &&
    row.endedAt === null &&
    row.result === null &&
    row.error === null
  )
    return {
      ...identity,
      status: 'running',
      endedAt: null,
      result: null,
      error: null,
    };
  if (
    row.status === 'success' &&
    row.endedAt !== null &&
    row.result !== null &&
    row.error === null
  )
    return {
      ...identity,
      status: 'success',
      endedAt: row.endedAt,
      result: decode(row.result),
      error: null,
    };
  if (
    (row.status === 'fail' || row.status === 'cancelled') &&
    row.endedAt !== null &&
    row.result === null &&
    row.error !== null
  )
    return {
      ...identity,
      status: row.status,
      endedAt: row.endedAt,
      result: null,
      error: decode(row.error),
    };
  throw new Error(`阶段状态损坏：${row.id}`);
}
export function factsRepository(db: StorageExecutor) {
  function owner(host: ProcessRecord): void {
    const current = db
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.runId, host.runId),
          eq(runs.hostProcessId, host.id),
          eq(runs.status, 'running'),
        ),
      )
      .get();
    if (!current) throw new Error('运行事实写入时宿主归属已改变或运行已结束');
  }
  const identity = (host: ProcessRecord) => ({
    runId: host.runId,
    hostProcessId: host.id,
  });
  return {
    agentCall(
      host: ProcessRecord,
      phaseId: number,
      record: AgentCallRecord,
    ): void {
      owner(host);
      const phase = db
        .select()
        .from(runPhases)
        .where(
          and(
            eq(runPhases.id, phaseId),
            eq(runPhases.hostProcessId, host.id),
            eq(runPhases.status, 'running'),
          ),
        )
        .get();
      if (
        !phase ||
        phase.runId !== host.runId ||
        record.hostProcessId !== host.id ||
        record.runId !== host.runId
      )
        throw new Error('角色调用与阶段或宿主归属不匹配');
      db.insert(runAgentCalls)
        .values({
          ...identity(host),
          phaseId,
          callId: record.id,
          recordedAt: new Date().toISOString(),
        })
        .run();
    },
    agentCalls(runId: string, hostProcessId?: number) {
      return db
        .select()
        .from(runAgentCalls)
        .where(
          hostProcessId === undefined
            ? eq(runAgentCalls.runId, runId)
            : and(
                eq(runAgentCalls.runId, runId),
                eq(runAgentCalls.hostProcessId, hostProcessId),
              ),
        )
        .orderBy(runAgentCalls.id)
        .all();
    },
    saveContext(host: ProcessRecord, snapshot: RunSavedContext): void {
      owner(host);
      const json = encode(snapshot);
      savedContext(json);
      db.insert(runContexts)
        .values({
          ...identity(host),
          snapshot: json,
          recordedAt: new Date().toISOString(),
        })
        .run();
    },
    context(hostProcessId: number): RunContextRecord | undefined {
      const row = db
        .select()
        .from(runContexts)
        .where(eq(runContexts.hostProcessId, hostProcessId))
        .get();
      return row && { ...row, snapshot: savedContext(row.snapshot) };
    },
    beginPhase(host: ProcessRecord, info: PhaseInfo): RunPhaseRecord {
      owner(host);
      const last = db
        .select({ sequence: runPhases.sequence })
        .from(runPhases)
        .where(eq(runPhases.runId, host.runId))
        .orderBy(desc(runPhases.sequence))
        .get();
      const row = db
        .insert(runPhases)
        .values({
          ...identity(host),
          sequence: (last?.sequence ?? 0) + 1,
          info: encode(info),
          status: 'running',
          startedAt: new Date().toISOString(),
        })
        .returning()
        .get();
      return phaseRecord(row);
    },
    endPhase(
      host: ProcessRecord,
      id: number,
      status: 'success' | 'fail' | 'cancelled',
      result: string | null,
      error: string | null,
    ): void {
      owner(host);
      const rows = db
        .update(runPhases)
        .set({ status, result, error, endedAt: new Date().toISOString() })
        .where(
          and(
            eq(runPhases.id, id),
            eq(runPhases.hostProcessId, host.id),
            eq(runPhases.status, 'running'),
          ),
        )
        .returning()
        .all();
      if (rows.length !== 1) throw new Error('阶段结束时状态或宿主归属已改变');
    },
    phases(runId: string, hostProcessId?: number): readonly RunPhaseRecord[] {
      return db
        .select()
        .from(runPhases)
        .where(
          hostProcessId === undefined
            ? eq(runPhases.runId, runId)
            : and(
                eq(runPhases.runId, runId),
                eq(runPhases.hostProcessId, hostProcessId),
              ),
        )
        .orderBy(runPhases.sequence)
        .all()
        .map(phaseRecord);
    },
    log(
      host: ProcessRecord,
      phaseId: number | null,
      payload: string,
      path: string,
    ): void {
      owner(host);
      db.insert(runLogs)
        .values({
          ...identity(host),
          phaseId,
          payload,
          path,
          recordedAt: new Date().toISOString(),
        })
        .run();
    },
    logs(runId: string): readonly RunLogRecord[] {
      return db
        .select()
        .from(runLogs)
        .where(eq(runLogs.runId, runId))
        .orderBy(runLogs.id)
        .all()
        .map((row) => ({ ...row, payload: decode(row.payload) }));
    },
    command(
      host: ProcessRecord,
      details: string,
      stdoutPath: string,
      stderrPath: string,
    ): void {
      owner(host);
      db.insert(runWorkspaceCommands)
        .values({
          ...identity(host),
          details,
          stdoutPath,
          stderrPath,
          recordedAt: new Date().toISOString(),
        })
        .run();
    },
    commands(runId: string): readonly RunWorkspaceCommandRecord[] {
      return db
        .select()
        .from(runWorkspaceCommands)
        .where(eq(runWorkspaceCommands.runId, runId))
        .orderBy(runWorkspaceCommands.id)
        .all()
        .map((row) => ({ ...row, details: decode(row.details) }));
    },
    check(host: ProcessRecord, phaseId: number, record: CheckRecord): void {
      owner(host);
      const phase = db
        .select()
        .from(runPhases)
        .where(
          and(
            eq(runPhases.id, phaseId),
            eq(runPhases.hostProcessId, host.id),
            eq(runPhases.status, 'running'),
          ),
        )
        .get();
      if (
        !phase ||
        phase.runId !== host.runId ||
        record.hostProcessId !== host.id ||
        record.runId !== host.runId
      )
        throw new Error('检查与阶段或宿主归属不匹配');
      db.insert(runChecks)
        .values({
          ...identity(host),
          phaseId,
          checkId: record.id,
          recordedAt: new Date().toISOString(),
        })
        .run();
    },
    checks(runId: string, hostProcessId?: number) {
      return db
        .select()
        .from(runChecks)
        .where(
          hostProcessId === undefined
            ? eq(runChecks.runId, runId)
            : and(
                eq(runChecks.runId, runId),
                eq(runChecks.hostProcessId, hostProcessId),
              ),
        )
        .orderBy(runChecks.id)
        .all();
    },
    diagnostic(
      host: ProcessRecord,
      kind: 'failure' | 'cleanup',
      location: string,
      error: string,
      phaseId: number | null = null,
    ): void {
      owner(host);
      db.insert(runDiagnostics)
        .values({
          ...identity(host),
          phaseId,
          kind,
          location,
          error,
          recordedAt: new Date().toISOString(),
        })
        .run();
    },
    diagnostics(runId: string): readonly RunDiagnostic[] {
      return db
        .select()
        .from(runDiagnostics)
        .where(eq(runDiagnostics.runId, runId))
        .orderBy(runDiagnostics.id)
        .all()
        .map((row) => ({ ...row, error: decode(row.error) }));
    },
  };
}
