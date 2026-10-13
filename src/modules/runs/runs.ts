import { isAbsolute, normalize } from 'node:path';
import { acquireResources, releaseResources } from '../coordination/index.js';
import type { StorageDatabase } from '../storage/index.js';
import { runRepository } from './repository.js';
import type {
  FinishRunOptions,
  FinishRunResult,
  RunEvent,
  RunRecord,
  StartRunOptions,
  StartRunResult,
} from './types.js';

function globalDatabase(database: StorageDatabase): void {
  if (database.scope !== 'global')
    throw new TypeError('运行记录使用全局数据库');
}

function nonempty(value: string, name: string): void {
  if (!value.trim() || value.includes('\0'))
    throw new TypeError(`${name} 不能为空或包含 NUL`);
}

/** 实际工作树创建/准备前调用；先取得内核锁，再保存运行事实。
 * 拒绝及冲突不修改旧结果。参数、身份、写锁和数据库异常原样传播并整体回滚。
 * 本方法不启动业务工作，也不接管 running 遗留记录。
 */
export function startRun(
  database: StorageDatabase,
  options: StartRunOptions,
): StartRunResult {
  globalDatabase(database);
  nonempty(options.host.runId, 'runId');
  nonempty(options.projectId, 'projectId');
  nonempty(options.workflow, 'workflow');
  nonempty(options.workspacePath, 'workspacePath');
  if (!isAbsolute(options.workspacePath))
    throw new TypeError('执行工作树必须是绝对路径');
  if (options.mode !== 'create' && options.mode !== 'reuse')
    throw new TypeError('运行模式必须是 create 或 reuse');
  const normalized = {
    ...options,
    workspacePath: normalize(options.workspacePath),
  };
  const acquired = acquireResources(database, {
    host: options.host,
    resources: [
      {
        resource: {
          kind: 'workspace',
          projectId: options.projectId,
          path: normalized.workspacePath,
        },
        access: options.workspaceAccess ?? 'write',
      },
      ...(options.resources ?? []),
    ],
  });
  if (acquired.status === 'conflict') return acquired;
  try {
    const result = database.transaction((db): StartRunResult => {
      const repository = runRepository(db);
      const previous = repository.get(options.host.runId);
      if (
        previous &&
        (previous.projectId !== options.projectId ||
          previous.workspacePath !== normalized.workspacePath)
      )
        return { status: 'rejected', reason: 'binding-mismatch' };
      if (previous && options.mode === 'create')
        return { status: 'rejected', reason: 'id-exists' };
      if (!previous && options.mode === 'reuse')
        return { status: 'rejected', reason: 'not-found' };
      if (previous?.status === 'running')
        return { status: 'rejected', reason: 'unfinished' };
      if (repository.hostUsed(options.host.id))
        return { status: 'rejected', reason: 'host-already-used' };
      const run = repository.start(normalized, previous);
      return { status: 'started', run, occupancies: acquired.occupancies };
    });
    if (result.status !== 'started')
      releaseResources(database, { host: options.host });
    return result;
  } catch (cause) {
    try {
      releaseResources(database, { host: options.host });
    } catch (cleanup) {
      throw new AggregateError([cause, cleanup], '启动及解锁失败', {
        cause: cleanup,
      });
    }
    throw cause;
  }
}

/** 业务收尾后保存最终结果；文件锁由调用方在 finally 单独释放。 */
export function finishRun(
  database: StorageDatabase,
  options: FinishRunOptions,
): FinishRunResult {
  globalDatabase(database);
  const outcome = options.outcome;
  if (
    outcome.status !== 'success' &&
    outcome.status !== 'fail' &&
    outcome.status !== 'cancelled'
  )
    throw new TypeError('未知运行结果');
  if (outcome.status === 'success') {
    if (outcome.reason !== null) throw new TypeError('成功结果不能带失败原因');
  } else nonempty(outcome.reason, '失败或取消原因');
  return database.transaction((db): FinishRunResult => {
    const repository = runRepository(db);
    const current = repository.get(options.host.runId);
    if (!current || current.hostProcessId !== options.host.id)
      return { status: 'retained', reason: 'ownership-mismatch' };
    if (current.status !== 'running')
      return { status: 'already-finished', run: current };
    const run = repository.finish(current, outcome);
    return { status: 'finished', run };
  });
}

/** 仅查询已保存事实；running、结束时间或缺少记录不代替进程核查。 */
export function getRun(
  database: StorageDatabase,
  runId: string,
): RunRecord | undefined {
  globalDatabase(database);
  return runRepository(database.db).get(runId);
}

export function listRunEvents(
  database: StorageDatabase,
  runId: string,
): readonly RunEvent[] {
  globalDatabase(database);
  return runRepository(database.db).events(runId);
}
