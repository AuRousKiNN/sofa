import { isAbsolute, normalize } from 'node:path';
import { acquireResources, releaseResources } from '../coordination/index.js';
import { confirmsScopeClosure } from '../processes/index.js';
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

/** 实际工作树创建/准备前调用；运行事实与全部占用同一短事务提交。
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
  return database.transaction((db): StartRunResult => {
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
    const acquired = acquireResources(
      database,
      {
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
      },
      db,
    );
    if (acquired.status === 'conflict') return acquired;
    const run = repository.start(normalized, previous);
    return { status: 'started', run, occupancies: acquired.occupancies };
  });
}

// releaseResources 的业务拒绝也必须使前面的最终结果及事件写入回滚。
class RetainedResources extends Error {
  constructor(
    readonly result: Extract<FinishRunResult, { status: 'retained' }>,
  ) {
    super(`运行占用保留：${result.reason}`);
  }
}

/** 业务收尾与 scope.close() 在事务外完成；最终结果、结束事实与释放同事务。
 * 真实关闭证明来源及宿主归属均须符合。重复结束不覆盖结果，陈旧结束不影响后次执行。
 * retained 保留运行/占用事实；调用者继续保存诊断及原始失败，不能宣称已经结束。
 * 数据库异常传播，修复后可使用同一宿主及原始关闭证明重试。
 */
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
  try {
    return database.transaction((db): FinishRunResult => {
      const repository = runRepository(db);
      const current = repository.get(options.host.runId);
      if (!current || current.hostProcessId !== options.host.id)
        return { status: 'retained', reason: 'ownership-mismatch' };
      if (!confirmsScopeClosure(options.closure, options.host))
        return { status: 'retained', reason: 'exit-unconfirmed' };
      if (current.status !== 'running')
        return { status: 'already-finished', run: current };
      const run = repository.finish(current, outcome);
      const released = releaseResources(
        database,
        { host: options.host, closure: options.closure },
        db,
      );
      if (released.status === 'retained') throw new RetainedResources(released);
      return { status: 'finished', run, releasedCount: released.count };
    });
  } catch (cause) {
    if (cause instanceof RetainedResources) return cause.result;
    throw cause;
  }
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
