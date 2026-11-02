import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  completionFileName,
  legacyCompletionFileName,
  temporarySuffix,
} from './artifacts.js';

const completionSchema = z.object({
  version: z.literal(1),
  runId: z.string().min(1),
  executionId: z.string().min(1),
  completedAt: z.string().datetime(),
});

/** 数据库已确认运行存在；成功事实只能在命令、数据库及锁均收尾后发布。 */
export function runCompletionStore(dataRoot: string, runId: string) {
  if (!/^[\w-]+$/.test(runId)) throw new Error('运行身份无效');
  function path(executionId?: string) {
    if (executionId !== undefined && !/^[\w-]+$/.test(executionId))
      throw new Error('执行身份无效');
    let base = realpathSync(dataRoot);
    for (const segment of ['runs', runId]) {
      base = join(base, segment);
      if (!lstatSync(base).isDirectory())
        throw new Error(`运行目录不是普通目录：${base}`);
    }
    return join(
      base,
      executionId === undefined
        ? legacyCompletionFileName
        : completionFileName(executionId),
    );
  }
  function read(executionId: string, legacy = false): boolean | null {
    let fd: number | undefined;
    try {
      fd = openSync(
        path(legacy ? undefined : executionId),
        constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
      );
      if (!fstatSync(fd).isFile()) throw new Error('收尾工件不是普通文件');
      const raw: unknown = JSON.parse(readFileSync(fd, 'utf8'));
      const value = completionSchema.parse(raw);
      if (value.runId !== runId) throw new Error('收尾工件身份不匹配');
      return value.executionId === executionId;
    } catch (cause) {
      if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT')
        return null;
      const name = legacy
        ? legacyCompletionFileName
        : completionFileName(executionId);
      throw new Error(`无法读取运行收尾工件：${runId}/${name}`, {
        cause,
      });
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  return {
    completed(executionId: string): boolean {
      // 专属记录优先；仅缺失时兼容旧版共享记录，绝不掩盖专属记录的读取错误。
      return read(executionId) ?? read(executionId, true) ?? false;
    },
    complete(executionId: string) {
      const target = path(executionId);
      const temporary = `${target}.${randomUUID()}${temporarySuffix}`;
      try {
        writeFileSync(
          temporary,
          JSON.stringify({
            version: 1,
            runId,
            executionId,
            completedAt: new Date().toISOString(),
          }) + '\n',
          { flag: 'wx', mode: 0o600 },
        );
        // 每次执行只发布自己的事实；旧执行晚到时不会覆盖恢复执行的记录。
        renameSync(temporary, target);
      } catch (cause) {
        rmSync(temporary, { force: true });
        throw cause;
      }
    },
  };
}
