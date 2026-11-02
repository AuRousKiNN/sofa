import { randomUUID } from 'node:crypto';
import {
  constants,
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  lstatSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  linkSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod';
import { tryLock, waitForLockSync } from 'fs-native-extensions';
import {
  executorLeaseName,
  reportFileName,
  stateFileName,
  stateLockName,
  temporaryName,
} from './artifacts.js';

const identity = z.object({
  version: z.literal(1),
  runId: z.string().min(1),
  role: z.string().min(1),
  claimId: z.string().min(1),
});
const stateSchema = identity.extend({
  status: z.enum(['claimed', 'failed']),
  requestedAt: z.string().datetime(),
  settings: z.record(z.string(), z.unknown()),
  error: z.string().nullable(),
  lease: z.string().uuid().optional(),
});
const reportSchema = identity.extend({
  completedAt: z.string().datetime(),
  result: z.record(z.string(), z.unknown()),
  evidence: z.unknown(),
});
export type BackgroundState = z.infer<typeof stateSchema>;
export type BackgroundReport = z.infer<typeof reportSchema>;
export interface BackgroundView {
  status:
    'none' | 'running' | 'unknown' | 'interrupted' | 'failed' | 'reported';
  state: BackgroundState | null;
  report: BackgroundReport | null;
}
/** 仅共享状态策略；请求入口、数据库事务与文件互斥仍分别核对。 */
export function canClaimBackgroundRole(status: BackgroundView['status']) {
  return ['none', 'interrupted', 'failed'].includes(status);
}
function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
/** 仅在已确认运行存在后调用；逐层拒绝逃出原运行目录的链接。 */
export function backgroundStore(dataRoot: string, runId: string, role: string) {
  if (![runId, role].every((value) => /^[\w-]+$/.test(value)))
    throw new Error('后台角色身份无效');
  function directory(create = false) {
    let base = realpathSync(dataRoot);
    for (const segment of ['runs', runId, role]) {
      const path = join(base, segment);
      try {
        lstatSync(path);
      } catch (cause) {
        if (!missing(cause)) throw cause;
        if (!create) return null;
        try {
          mkdirSync(path, { mode: 0o700 });
        } catch (error) {
          if (!(
            error instanceof Error &&
            'code' in error &&
            error.code === 'EEXIST'
          ))
            throw error;
        }
      }
      const actual = realpathSync(path);
      const tail = relative(base, actual);
      if (!tail || tail === '..' || tail.startsWith('../'))
        throw new Error(`后台角色目录超出运行目录：${path}`);
      base = actual;
    }
    return base;
  }
  function read<T>(name: string, schema: z.ZodType<T>): T | null {
    const base = directory();
    if (!base) return null;
    const path = join(base, name);
    try {
      lstatSync(path);
    } catch (cause) {
      if (missing(cause)) return null;
      throw cause;
    }
    try {
      const fd = openSync(
        path,
        constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
      );
      try {
        if (!fstatSync(fd).isFile()) throw new Error('工件不是普通文件');
        const raw: unknown = JSON.parse(readFileSync(fd, 'utf8'));
        const value = schema.parse(raw);
        const owner = identity.parse(value);
        if (owner.runId !== runId || owner.role !== role)
          throw new Error('工件身份不匹配');
        return value;
      } finally {
        closeSync(fd);
      }
    } catch (cause) {
      throw new Error(`无法读取后台角色工件：${path}`, { cause });
    }
  }
  function leasePath(lease: string) {
    const base = directory();
    if (!base) throw new Error('后台角色目录不可用');
    return join(base, executorLeaseName(lease));
  }
  function liveness(
    state: BackgroundState,
  ): 'running' | 'unknown' | 'interrupted' {
    // 旧认领没有可核实的执行锁，不能据此允许并发重跑。
    if (!state.lease) return 'unknown';
    try {
      const fd = openSync(
        leasePath(state.lease),
        constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOFOLLOW,
      );
      try {
        if (!fstatSync(fd).isFile()) return 'unknown';
        // 查询共享探测锁，避免其他查询被误认成持有排他锁的执行者。
        return tryLock(fd, { shared: true }) ? 'interrupted' : 'running';
      } finally {
        closeSync(fd);
      }
    } catch {
      return 'unknown';
    }
  }
  // 锁载体永不删除；短同步临界区覆盖检查身份到原子发布的全过程。
  function mutate<T>(action: () => T): T {
    const base = directory(true);
    if (!base) throw new Error('后台角色目录不可用');
    const fd = openSync(
      join(base, stateLockName),
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      if (!fstatSync(fd).isFile()) throw new Error('后台角色锁不是普通文件');
      waitForLockSync(fd);
      return action();
    } finally {
      closeSync(fd);
    }
  }
  function view(): BackgroundView {
    try {
      // 正式结果是完成事实；残留认领不影响查询。
      const report = read(reportFileName, reportSchema);
      if (report) return { status: 'reported', state: null, report };
      const state = read(stateFileName, stateSchema);
      return {
        status:
          state?.status === 'failed'
            ? 'failed'
            : state
              ? liveness(state)
              : 'none',
        state,
        report: null,
      };
    } catch (cause) {
      throw new Error(`读取 ${runId}/${role} 失败`, { cause });
    }
  }
  function publish(name: string, value: unknown, exclusive: boolean) {
    const base = directory(true);
    if (!base) throw new Error('后台角色目录不可用');
    const temporary = join(base, temporaryName(name, randomUUID()));
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    try {
      if (exclusive) linkSync(temporary, join(base, name));
      else renameSync(temporary, join(base, name));
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  return {
    view,
    directory: () => directory(true),
    claim(settings: Record<string, unknown>) {
      return mutate(() => {
        const previous = view();
        if (!canClaimBackgroundRole(previous.status)) return null;
        const lease = randomUUID();
        const fd = openSync(leasePath(lease), 'wx+', 0o600);
        try {
          if (!tryLock(fd)) throw new Error('无法持有后台执行锁');
          const state: BackgroundState = {
            version: 1,
            runId,
            role,
            claimId: randomUUID(),
            status: 'claimed',
            requestedAt: new Date().toISOString(),
            settings,
            error: null,
            lease,
          };
          publish('state.json', state, previous.status === 'none');
          return { state, fd, close: () => closeSync(fd) };
        } catch (cause) {
          closeSync(fd);
          throw cause;
        }
      });
    },
    owns(claimId: string, fd: number) {
      const current = view();
      if (
        current.state?.claimId !== claimId ||
        !current.state.lease ||
        current.state.status !== 'claimed'
      )
        return false;
      const expected = lstatSync(leasePath(current.state.lease));
      const actual = fstatSync(fd);
      return (
        expected.isFile() &&
        actual.isFile() &&
        expected.dev === actual.dev &&
        expected.ino === actual.ino
      );
    },
    fail(claimId: string, error: string) {
      mutate(() => {
        const current = view();
        if (
          current.report ||
          current.state?.claimId !== claimId ||
          current.state.status !== 'claimed'
        )
          return;
        publish(
          'state.json',
          { ...current.state, status: 'failed', error },
          false,
        );
      });
    },
    complete(
      claimId: string,
      result: Record<string, unknown>,
      evidence: unknown,
    ) {
      return mutate(() => {
        const current = view();
        if (current.report) return;
        if (
          current.state?.claimId !== claimId ||
          current.state.status !== 'claimed'
        )
          throw new Error('后台角色认领不匹配');
        publish(
          reportFileName,
          {
            version: 1,
            runId,
            role,
            claimId,
            completedAt: new Date().toISOString(),
            result,
            evidence,
          },
          true,
        );
      });
    },
  };
}
