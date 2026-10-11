import { open } from 'node:fs/promises';
import type { StorageDatabase } from '../storage/index.js';
import { listProcessRecords } from '../processes/index.js';
import type { ProcessRecord } from '../processes/index.js';
import { getRun, listRunEvents } from './runs.js';
import { runRepository } from './repository.js';
import {
  getRunContext,
  listRunChecks,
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
  readonly run: RunRecord;
  readonly contexts: readonly RunContextRecord[];
  readonly phases: readonly RunPhaseRecord[];
  readonly checks: readonly RunCheckRecord[];
  readonly processes: readonly ProcessRecord[];
  readonly events: readonly RunEvent[];
  readonly logs: readonly RunLogRecord[];
  readonly workspaceCommands: readonly RunWorkspaceCommandRecord[];
  readonly diagnostics: readonly RunDiagnostic[];
}
export interface RunLogFile {
  readonly path: string;
  readonly source: string;
  readonly hostProcessId: number;
  readonly complete: boolean;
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
    return {
      run,
      contexts,
      events,
      phases: listRunPhases(database, runId),
      checks: listRunChecks(database, runId),
      processes: listProcessRecords(database, runId),
      logs: listRunLogs(database, runId),
      workspaceCommands: listRunWorkspaceCommands(database, runId),
      diagnostics: listRunDiagnostics(database, runId),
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
