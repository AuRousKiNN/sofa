import type { StorageDatabase } from '../storage/index.js';
import { getCheckRecord } from '../checks/index.js';
import { getAgentCall } from '../agents/index.js';
import type { RunCheckRecord } from './records.js';
import { factsRepository } from './facts-repository.js';
function repository(database: StorageDatabase) {
  if (database.scope !== 'global')
    throw new TypeError('运行事实使用全局数据库');
  return factsRepository(database.db);
}
/** 仅读取持久化事实，不推断 OS 存活；历史可按实际宿主筛选。 */
export function listRunPhases(
  database: StorageDatabase,
  runId: string,
  hostProcessId?: number,
) {
  return repository(database).phases(runId, hostProcessId);
}
export function getRunContext(
  database: StorageDatabase,
  hostProcessId: number,
) {
  return repository(database).context(hostProcessId);
}
export function listRunLogs(database: StorageDatabase, runId: string) {
  return repository(database).logs(runId);
}
export function listRunWorkspaceCommands(
  database: StorageDatabase,
  runId: string,
) {
  return repository(database).commands(runId);
}
export function listRunDiagnostics(database: StorageDatabase, runId: string) {
  return repository(database).diagnostics(runId);
}

export function listRunChecks(
  database: StorageDatabase,
  runId: string,
  hostProcessId?: number,
): readonly RunCheckRecord[] {
  return repository(database)
    .checks(runId, hostProcessId)
    .map((link) => {
      const check = getCheckRecord(database, link.checkId);
      if (
        !check ||
        check.hostProcessId !== link.hostProcessId ||
        check.runId !== link.runId
      )
        throw new Error('运行检查关联损坏');
      return { ...link, check };
    });
}

export function listRunAgentCalls(
  database: StorageDatabase,
  runId: string,
  hostProcessId?: number,
) {
  return repository(database)
    .agentCalls(runId, hostProcessId)
    .map((link) => {
      const call = getAgentCall(database, link.callId);
      if (
        !call ||
        call.hostProcessId !== link.hostProcessId ||
        call.runId !== link.runId
      )
        throw new Error('运行角色调用关联损坏');
      return { ...link, call };
    });
}
