import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tryLock } from 'fs-native-extensions';
import type { ResourceClaim } from './types.js';

export interface HeldLock {
  readonly fd: number;
  readonly key: string;
}

/** 缺失的尾部逐段拼回最近真实父目录，使创建前后及符号链接别名一致。 */
export function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch (cause) {
    if (!(cause instanceof Error && 'code' in cause && cause.code === 'ENOENT'))
      throw cause;
    const parent = dirname(path);
    if (parent === path) throw cause;
    return join(canonicalPath(parent), basename(path));
  }
}

export function closeLocks(locks: readonly HeldLock[]): void {
  const errors: unknown[] = [];
  for (const { fd } of [...locks].reverse()) {
    try {
      closeSync(fd);
    } catch (cause) {
      errors.push(cause);
    }
  }
  if (errors.length) throw new AggregateError(errors, '关闭文件锁失败');
}

export function takeLocks(
  databasePath: string,
  claims: readonly ResourceClaim[],
):
  | { status: 'acquired'; locks: readonly HeldLock[] }
  | { status: 'conflict'; claim: ResourceClaim } {
  const directory = join(dirname(canonicalPath(databasePath)), 'locks');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const locks: HeldLock[] = [];
  try {
    for (const claim of claims) {
      const key = lockKey(claim);
      const fd = openSync(join(directory, `${key}.lock`), 'a+', 0o600);
      locks.push({ fd, key });
      if (
        !tryLock(fd, {
          shared: claim.access === 'read' && claim.resourceKind !== 'workspace',
        })
      ) {
        closeLocks(locks.splice(0));
        return { status: 'conflict', claim };
      }
    }
    return { status: 'acquired', locks };
  } catch (cause) {
    try {
      closeLocks(locks);
    } catch (cleanup) {
      throw new AggregateError([cause, cleanup], '申请及关闭文件锁失败', {
        cause: cleanup,
      });
    }
    throw cause;
  }
}

export function lockKey(claim: ResourceClaim): string {
  // 工作树身份只取实际路径，不因项目登记变化而绕过互斥。
  const identity = [
    claim.resourceKind,
    claim.resourceKind === 'workspace' ? '' : claim.projectId,
    claim.resourceKey,
  ];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
