import { isAbsolute } from 'node:path';
import { canonicalPath, takeLocks, closeLocks, lockKey } from './locks.js';
import type { HeldLock } from './locks.js';
import { getHostProcessRecord } from '../processes/index.js';
import type { ProcessRecord } from '../processes/index.js';
import type { StorageDatabase } from '../storage/index.js';
import { occupancyRepository } from './repository.js';
import type {
  AcquireOptions,
  AcquireResult,
  ReleaseOptions,
  ReleaseResult,
  ResourceClaim,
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
        resourceKey = canonicalPath(resource.path);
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
        (resource.kind === 'workspace' ||
          claim.projectId === resource.projectId) &&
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
        access: resource.kind === 'workspace' ? 'write' : access,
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

// 句柄仅归属于取得锁的原始宿主对象；数据库回滚或历史诊断行不拥有锁。
const held = new WeakMap<ProcessRecord, readonly HeldLock[]>();

/** 先取得非阻塞内核锁，再登记诊断；任何失败均关闭本次已取得的句柄。 */
export function acquireResources(
  database: StorageDatabase,
  options: AcquireOptions,
): AcquireResult {
  if (database.scope !== 'global' || database.inTransaction)
    throw new TypeError('文件锁申请必须在全局库事务外');
  if (held.has(options.host)) throw new Error('本次宿主已经持有资源');
  if (!ownsHost(database, options.host))
    throw new Error(`宿主进程记录归属不符：${options.host.id}`);
  const claims = claimsFor(options);
  const result = takeLocks(database.path, claims);
  if (result.status === 'conflict') {
    // 诊断行可能尚未提交或来自旧宿主，不能据此推断实际持有者。
    return {
      status: 'conflict',
      conflicts: [{ requested: result.claim, occupancy: null }],
    };
  }
  try {
    const occupancies = database.transaction((db) =>
      occupancyRepository(db).register(
        claims,
        options.host.runId,
        options.host.id,
      ),
    );
    held.set(options.host, result.locks);
    return { status: 'acquired', occupancies };
  } catch (cause) {
    try {
      closeLocks(result.locks);
    } catch (cleanup) {
      throw new AggregateError([cause, cleanup], '登记资源与解锁失败', {
        cause: cleanup,
      });
    }
    throw cause;
  }
}

/** 业务及有限进程收尾完成后调用；即使诊断删除失败也在 finally 解锁。 */
export function releaseResources(
  database: StorageDatabase,
  options: ReleaseOptions,
): ReleaseResult {
  const locks = held.get(options.host);
  if (!locks) return { status: 'released', count: 0 };
  held.delete(options.host);
  const errors: unknown[] = [];
  let count = 0;
  try {
    count = database.transaction((db) =>
      occupancyRepository(db).release(options.host.runId, options.host.id),
    );
  } catch (cause) {
    errors.push(cause);
  } finally {
    try {
      closeLocks(locks);
    } catch (cause) {
      errors.push(cause);
    }
  }
  if (errors.length)
    throw new AggregateError(errors, '资源诊断收尾或解锁失败', {
      cause: errors[0],
    });
  return { status: 'released', count };
}

/** 只读持久化事实；记录存在与否不构成退出证据。 */
export function listResourceOccupancies(
  database: StorageDatabase,
): readonly ResourceOccupancy[] {
  if (database.scope !== 'global')
    throw new TypeError('资源占用使用全局数据库');
  return occupancyRepository(database.db).list();
}

/** 项目维护仅把仍被内核锁持有的诊断项视作活动；历史行不阻塞维护。 */
export function hasActiveProjectResources(
  database: StorageDatabase,
  projectId: string,
  host: ProcessRecord,
): boolean {
  return listResourceOccupancies(database).some((row) => {
    if (row.projectId !== projectId || row.hostProcessId === host.id)
      return false;
    // 旧诊断可能指向本次已经取得的同一把锁，不能把自己误判成旧持有者。
    if (held.get(host)?.some((lock) => lock.key === lockKey(row))) return false;
    const result = takeLocks(database.path, [{ ...row, access: 'write' }]);
    if (result.status === 'conflict') return true;
    closeLocks(result.locks);
    return false;
  });
}
