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
});
const reportSchema = identity.extend({
  completedAt: z.string().datetime(),
  result: z.record(z.string(), z.unknown()),
  evidence: z.unknown(),
});
export type BackgroundState = z.infer<typeof stateSchema>;
export type BackgroundReport = z.infer<typeof reportSchema>;
export interface BackgroundView {
  status: 'none' | 'unknown' | 'failed' | 'reported';
  state: BackgroundState | null;
  report: BackgroundReport | null;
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
  function view(): BackgroundView {
    try {
      // 正式结果是完成事实；残留认领不影响查询。
      const report = read('report.json', reportSchema);
      if (report) return { status: 'reported', state: null, report };
      const state = read('state.json', stateSchema);
      return {
        status:
          state?.status === 'failed' ? 'failed' : state ? 'unknown' : 'none',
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
    const temporary = join(base, `.${name}.${randomUUID()}.tmp`);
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
    claim(settings: Record<string, unknown>): BackgroundState | null {
      if (view().status !== 'none') return null;
      const state: BackgroundState = {
        version: 1,
        runId,
        role,
        claimId: randomUUID(),
        status: 'claimed',
        requestedAt: new Date().toISOString(),
        settings,
        error: null,
      };
      try {
        publish('state.json', state, true);
        return state;
      } catch (cause) {
        if (
          cause instanceof Error &&
          'code' in cause &&
          cause.code === 'EEXIST'
        )
          return null;
        throw cause;
      }
    },
    fail(claimId: string, error: string) {
      const current = view();
      if (current.report || current.state?.claimId !== claimId) return;
      publish(
        'state.json',
        { ...current.state, status: 'failed', error },
        false,
      );
    },
    complete(
      claimId: string,
      result: Record<string, unknown>,
      evidence: unknown,
    ) {
      const current = view();
      if (current.report) return;
      if (
        current.state?.claimId !== claimId ||
        current.state.status !== 'claimed'
      )
        throw new Error('后台角色认领不匹配');
      publish(
        'report.json',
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
    },
  };
}
