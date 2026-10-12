import { open } from 'node:fs/promises';
import {
  deliveryDetails,
  listDecompositionPublications,
  listSpecificationPublications,
} from '../delivery/index.js';
import type {
  DecompositionPublication,
  SpecificationPublication,
} from '../delivery/index.js';
import type { StorageDatabase } from '../storage/index.js';
import { listProcessRecords } from '../processes/index.js';
import {
  listAgentCalls,
  listAgentTurns,
  listAgentOutputs,
  listAgentThreads,
  summarizeAgentUsage,
} from '../agents/index.js';
import type { AgentUsageSummary } from '../agents/index.js';
import type { ProcessRecord } from '../processes/index.js';
import { getRun, listRunEvents } from './runs.js';
import { runRepository } from './repository.js';
import {
  getRunContext,
  listRunChecks,
  listRunAgentCalls,
  listRunDiagnostics,
  listRunLogs,
  listRunPhases,
  listRunWorkspaceCommands,
} from './facts.js';
import type { RunRecord, RunEvent } from './types.js';
import type {
  RunContextRecord,
  RunPhaseRecord,
  RunCheckRecord,
  RunDiagnostic,
  RunLogRecord,
  RunWorkspaceCommandRecord,
} from './records.js';

export interface RunDetails {
  readonly delivery: ReturnType<typeof deliveryDetails>;
  readonly decompositions: readonly DecompositionPublication[];
  readonly specifications: readonly SpecificationPublication[];
  readonly run: RunRecord;
  readonly contexts: readonly RunContextRecord[];
  readonly phases: readonly RunPhaseRecord[];
  readonly checks: readonly RunCheckRecord[];
  readonly processes: readonly ProcessRecord[];
  readonly events: readonly RunEvent[];
  readonly logs: readonly RunLogRecord[];
  readonly workspaceCommands: readonly RunWorkspaceCommandRecord[];
  readonly diagnostics: readonly RunDiagnostic[];
  readonly agentCalls: readonly RunAgentCallDetails[];
  /** 包含尚未关联成功的已知调用，避免持久化故障隐藏实际事实。 */
  readonly unlinkedAgentCalls: readonly RunAgentCallDetails[];
  readonly agentThreads: ReturnType<typeof listAgentThreads>;
  readonly agentUsage: AgentUsageSummary;
}
export interface RunAgentCallDetails {
  readonly phaseId: number | null;
  readonly call: ReturnType<typeof listAgentCalls>[number];
  readonly turns: ReturnType<typeof listAgentTurns>;
  readonly outputs: ReturnType<typeof listAgentOutputs>;
}
export function runAgentSummary(details: RunDetails, hostProcessId?: number) {
  const calls = [...details.agentCalls, ...details.unlinkedAgentCalls].filter(
    (detail) =>
      hostProcessId === undefined ||
      detail.call.hostProcessId === hostProcessId,
  );
  const turns = calls.flatMap((detail) => detail.turns);
  return {
    calls: calls.length,
    turns: turns.length,
    usage: summarizeAgentUsage(turns),
  };
}
export interface RunLogFile {
  readonly path: string;
  readonly source: string;
  readonly hostProcessId: number;
  readonly complete: boolean;
  /** 调用仍在活动中，文件可能尚未落盘；与完整性未知分别表达。 */
  readonly pending?: boolean;
}
/** 只查询持久化事实；未给项目 ID 时查询本机全部历史。 */
export function listRuns(
  database: StorageDatabase,
  projectId?: string,
): readonly RunRecord[] {
  if (database.scope !== 'global')
    throw new TypeError('运行查询使用全局数据库');
  return runRepository(database.db).list(projectId);
}
/** 在共用短事务内读取一致的快照，不核查、清理或接管现场。 */
export function getRunDetails(
  database: StorageDatabase,
  runId: string,
): RunDetails | undefined {
  return database.transaction(() => {
    const run = getRun(database, runId);
    if (!run) return undefined;
    const events = listRunEvents(database, runId);
    const contexts = [
      ...new Set(events.map((event) => event.hostProcessId)),
    ].flatMap((id) => {
      const context = getRunContext(database, id);
      return context ? [context] : [];
    });
    const links = listRunAgentCalls(database, runId);
    const calls = listAgentCalls(database, runId).map(
      (call): RunAgentCallDetails => ({
        call,
        phaseId: links.find((link) => link.callId === call.id)?.phaseId ?? null,
        turns: listAgentTurns(database, call.id),
        outputs: listAgentOutputs(database, call.id),
      }),
    );
    return {
      run,
      delivery: deliveryDetails(database, runId),
      specifications: listSpecificationPublications(database, runId),
      decompositions: listDecompositionPublications(database, runId),
      contexts,
      events,
      phases: listRunPhases(database, runId),
      checks: listRunChecks(database, runId),
      processes: listProcessRecords(database, runId),
      logs: listRunLogs(database, runId),
      workspaceCommands: listRunWorkspaceCommands(database, runId),
      diagnostics: listRunDiagnostics(database, runId),
      agentCalls: calls.filter((detail) => detail.phaseId !== null),
      unlinkedAgentCalls: calls.filter((detail) => detail.phaseId === null),
      agentThreads: listAgentThreads(database, runId),
      agentUsage: summarizeAgentUsage(calls.flatMap((detail) => detail.turns)),
    };
  });
}
export function runLogFiles(details: RunDetails): readonly RunLogFile[] {
  const files: RunLogFile[] = details.logs.map((log) => ({
    path: log.path,
    source: '宿主日志',
    hostProcessId: log.hostProcessId,
    complete:
      details.run.status !== 'running' ||
      log.hostProcessId !== details.run.hostProcessId,
  }));
  for (const command of details.workspaceCommands)
    for (const [stream, path] of [
      ['stdout', command.stdoutPath],
      ['stderr', command.stderrPath],
    ] as const)
      files.push({
        path,
        source: `工作区命令 #${command.id} ${stream}`,
        hostProcessId: command.hostProcessId,
        complete: true,
      });
  for (const { check } of details.checks)
    for (const [stream, path] of [
      ['stdout', check.stdoutPath],
      ['stderr', check.stderrPath],
    ] as const)
      files.push({
        path,
        source: `检查 ${check.name} #${check.id} ${stream}`,
        hostProcessId: check.hostProcessId,
        complete: check.logsComplete,
      });
  for (const { call, turns } of [
    ...details.agentCalls,
    ...details.unlinkedAgentCalls,
  ]) {
    for (const turn of turns)
      for (const [stream, path] of [
        ['stdout', turn.stdoutPath],
        ['stderr', turn.stderrPath],
        ['output', turn.outputPath],
      ] as const)
        files.push({
          path,
          source: `角色 ${call.role} 调用 #${call.id} turn #${turn.sequence} ${stream}`,
          hostProcessId: call.hostProcessId,
          complete: turn.logsComplete,
          pending: call.status === 'running',
        });
  }
  return [...new Map(files.map((file) => [file.path, file])).values()];
}
/** 有界内存读取引用文件；不订阅追加，运行中只显示读取时可见的内容。 */
export async function* readRunLogFile(path: string): AsyncGenerator<string> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    if (size === 0) return;
    const stream = file.createReadStream({
      encoding: 'utf8',
      start: 0,
      end: size - 1,
      autoClose: false,
    });
    try {
      for await (const chunk of stream) {
        if (typeof chunk !== 'string') throw new TypeError('日志流未返回文本');
        yield chunk;
      }
    } finally {
      stream.destroy();
    }
  } finally {
    await file.close();
  }
}
