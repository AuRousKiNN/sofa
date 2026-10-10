import { isAbsolute, normalize } from 'node:path';
import {
  confirmsScopeClosure,
  getHostProcessRecord,
} from '../processes/index.js';
import type { ProcessRecord } from '../processes/index.js';
import type { StorageDatabase, StorageExecutor } from '../storage/index.js';
import { occupancyRepository } from './repository.js';
import type {
  AcquireOptions,
  AcquireResult,
  ReleaseOptions,
  ReleaseResult,
  ResourceClaim,
  ResourceConflict,
  ResourceOccupancy,
} from './types.js';

function nonempty(value: string, name: string): void {
  if (!value.trim() || value.includes('\0'))
    throw new TypeError(`${name} 不能为空或包含 NUL`);
}

function claimsFor(options: AcquireOptions): ResourceClaim[] {
  nonempty(options.host.runId, 'runId');
  const claims: ResourceClaim[] = [
    {
      resourceKind: 'run',
      projectId: '',
      resourceKey: options.host.runId,
      access: 'write',
    },
  ];
  for (const { resource, access } of options.resources) {
    if (access !== 'read' && access !== 'write')
      throw new TypeError('访问方式必须是 read 或 write');
    nonempty(resource.projectId, 'projectId');
    let resourceKey: string;
    switch (resource.kind) {
      case 'workspace':
      case 'document':
        nonempty(resource.path, '资源路径');
        if (!isAbsolute(resource.path))
          throw new TypeError('资源路径必须是绝对路径');
        resourceKey = normalize(resource.path);
        break;
      case 'installation':
        resourceKey = resource.projectId;
        break;
      case 'acceptance-history':
        nonempty(resource.key, '验收历史键');
        resourceKey = resource.key;
        break;
      default:
        throw new TypeError('未知资源种类');
    }
    const existing = claims.find(
      (claim) =>
        claim.resourceKind === resource.kind &&
        claim.projectId === resource.projectId &&
        claim.resourceKey === resourceKey,
    );
    // 一次申请中重复读写同一资源，按最强访问方式登记一份。
    if (existing) {
      if (access === 'write')
        claims[claims.indexOf(existing)] = { ...existing, access };
    } else {
      claims.push({
        resourceKind: resource.kind,
        projectId: resource.projectId,
        resourceKey,
        access,
      });
    }
  }
  return claims;
}

function ownsHost(database: StorageDatabase, host: ProcessRecord): boolean {
  const saved = getHostProcessRecord(database, host.id);
  return (
    host.kind === 'host' &&
    host.hostProcessId === null &&
    host.pid === process.pid &&
    host.startMarker !== null &&
    saved !== undefined &&
    saved.endedAt === null &&
    saved.runId === host.runId &&
    saved.pid === host.pid &&
    saved.startMarker === host.startMarker &&
    saved.command === host.command &&
    saved.startedAt === host.startedAt
  );
}

function operate(
  database: StorageDatabase,
  executor: StorageExecutor | undefined,
  action: (db: StorageExecutor) => AcquireResult,
): AcquireResult;
function operate(
  database: StorageDatabase,
  executor: StorageExecutor | undefined,
  action: (db: StorageExecutor) => ReleaseResult,
): ReleaseResult;
function operate(
  database: StorageDatabase,
  executor: StorageExecutor | undefined,
  action: (db: StorageExecutor) => AcquireResult | ReleaseResult,
): AcquireResult | ReleaseResult {
  if (database.scope !== 'global')
    throw new TypeError('资源占用使用全局数据库');
  if (executor !== undefined) {
    if (executor !== database.db || !database.inTransaction) {
      throw new TypeError('共用执行器必须属于当前全局库的活动短事务');
    }
    return action(executor);
  }
  return database.transaction(action);
}

/** 全部检查与登记同一 BEGIN IMMEDIATE；可传入 runs 所组织事务的执行器。
 * 冲突是业务返回，不排队、不读取 OS、不自动核查或清理遗留占用。
 * 参数、归属、数据库写入或写锁超时异常向调用者传播，事务整体回滚。
 */
export function acquireResources(
  database: StorageDatabase,
  options: AcquireOptions,
  executor?: StorageExecutor,
): AcquireResult {
  const claims = claimsFor(options);
  return operate(database, executor, (db): AcquireResult => {
    if (!ownsHost(database, options.host))
      throw new Error(`宿主进程记录归属不符：${options.host.id}`);
    const repository = occupancyRepository(db);
    const existing = repository.matching(claims);
    const conflicts: ResourceConflict[] = [];
    for (const requested of claims) {
      for (const occupancy of existing) {
        if (
          requested.resourceKind === occupancy.resourceKind &&
          requested.projectId === occupancy.projectId &&
          requested.resourceKey === occupancy.resourceKey &&
          (requested.access === 'write' || occupancy.access === 'write')
        ) {
          conflicts.push({ requested, occupancy });
        }
      }
    }
    if (conflicts.length) return { status: 'conflict', conflicts };
    return {
      status: 'acquired',
      occupancies: repository.register(
        claims,
        options.host.runId,
        options.host.id,
      ),
    };
  });
}

/** 先在事务外关闭执行范围，再与 runs 最终结果共用结束事务。
 * 仅释放本次宿主记录的占用；不接受手工拼装的关闭证明，不用于遗留维护。
 * 重复释放为零条；同 ID 已被后次执行占用时明确拒绝陈旧收尾。
 */
export function releaseResources(
  database: StorageDatabase,
  options: ReleaseOptions,
  executor?: StorageExecutor,
): ReleaseResult {
  return operate(database, executor, (db): ReleaseResult => {
    if (!ownsHost(database, options.host))
      return { status: 'retained', reason: 'ownership-mismatch' };
    if (!confirmsScopeClosure(options.closure, options.host))
      return { status: 'retained', reason: 'exit-unconfirmed' };
    const repository = occupancyRepository(db);
    const occupancies = repository.forRun(options.host.runId);
    if (
      occupancies.some(
        (occupancy) => occupancy.hostProcessId !== options.host.id,
      )
    ) {
      return { status: 'retained', reason: 'ownership-mismatch' };
    }
    return {
      status: 'released',
      count: repository.release(options.host.runId, options.host.id),
    };
  });
}

/** 只读持久化事实；记录存在与否不构成退出证据。 */
export function listResourceOccupancies(
  database: StorageDatabase,
): readonly ResourceOccupancy[] {
  if (database.scope !== 'global')
    throw new TypeError('资源占用使用全局数据库');
  return occupancyRepository(database.db).list();
}
