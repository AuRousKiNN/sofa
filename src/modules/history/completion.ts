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

const completionSchema = z.object({
  version: z.literal(1),
  runId: z.string().min(1),
  executionId: z.string().min(1),
  completedAt: z.string().datetime(),
});

/** 数据库已确认运行存在；成功事实只能在命令、数据库及锁均收尾后发布。 */
export function runCompletionStore(dataRoot: string, runId: string) {
  if (!/^[\w-]+$/.test(runId)) throw new Error('运行身份无效');
  function path() {
    let base = realpathSync(dataRoot);
    for (const segment of ['runs', runId]) {
      base = join(base, segment);
      if (!lstatSync(base).isDirectory())
        throw new Error(`运行目录不是普通目录：${base}`);
    }
    return join(base, 'host-completed.json');
  }
  return {
    completed(executionId: string): boolean {
      let fd: number | undefined;
      try {
        fd = openSync(
          path(),
          constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
        );
        if (!fstatSync(fd).isFile()) throw new Error('收尾工件不是普通文件');
        const raw: unknown = JSON.parse(readFileSync(fd, 'utf8'));
        const value = completionSchema.parse(raw);
        if (value.runId !== runId) throw new Error('收尾工件身份不匹配');
        return value.executionId === executionId;
      } catch (cause) {
        if (
          cause instanceof Error &&
          'code' in cause &&
          cause.code === 'ENOENT'
        )
          return false;
        throw new Error(`无法读取运行收尾工件：${runId}/host-completed.json`, {
          cause,
        });
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    },
    complete(executionId: string) {
      const target = path();
      const temporary = `${target}.${randomUUID()}.tmp`;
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
        // 原子发布是最后一步；成功后没有其他可能失败的收尾操作。
        renameSync(temporary, target);
      } catch (cause) {
        rmSync(temporary, { force: true });
        throw cause;
      }
    },
  };
}
