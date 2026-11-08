import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { temporaryName } from './artifacts.js';

const qualitySchema = z.object({
  passed: z.boolean(),
  checks: z.array(
    z
      .object({
        name: z.string(),
        passed: z.boolean().optional(),
        result: z.record(z.string(), z.unknown()),
        stdout: z.string().optional(),
        stderr: z.string().optional(),
      })
      .passthrough(),
  ),
});

/** 从同一已完成尝试生成只读交接材料；数据库仍是检查事实的权威来源。 */
export function writeQualityEvidence(
  dataRoot: string,
  input: {
    runId: string;
    stageId: string;
    round: number;
    attemptId: string;
    attempt: number;
    result: unknown;
    commands: { id: string; stdout: string; stderr: string }[];
  },
): string {
  if (
    ![input.runId, input.stageId, input.attemptId].every((id) =>
      /^[\w-]+$/.test(id),
    ) ||
    !Number.isSafeInteger(input.round) ||
    input.round < 0
  )
    throw new Error('质量证据身份无效');
  const result = qualitySchema.parse(input.result);
  const contents =
    JSON.stringify(
      {
        version: 1,
        runId: input.runId,
        stageId: input.stageId,
        round: input.round,
        attemptId: input.attemptId,
        attempt: input.attempt,
        passed: result.passed,
        checks: result.checks.map((check) => ({
          ...check,
          id:
            input.commands.find(
              (command) =>
                check.stdout !== undefined &&
                check.stderr !== undefined &&
                command.stdout === check.stdout &&
                command.stderr === check.stderr,
            )?.id ?? null,
        })),
      },
      null,
      2,
    ) + '\n';
  let directory = realpathSync(dataRoot);
  for (const segment of ['runs', input.runId]) {
    directory = join(directory, segment);
    try {
      mkdirSync(directory, { mode: 0o700 });
    } catch (cause) {
      if (!(
        cause instanceof Error &&
        'code' in cause &&
        cause.code === 'EEXIST'
      ))
        throw cause;
    }
    if (!lstatSync(directory).isDirectory())
      throw new Error(`运行目录不是普通目录：${directory}`);
  }
  const name = `quality-${input.round}-${input.attemptId}.json`;
  const target = join(directory, name);
  function existing(): boolean {
    let fd: number | undefined;
    try {
      fd = openSync(
        target,
        constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
      );
      if (!fstatSync(fd).isFile()) throw new Error('质量证据不是普通文件');
      if (readFileSync(fd, 'utf8') !== contents)
        throw new Error('质量证据与已保存检查记录不一致');
      return true;
    } catch (cause) {
      if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT')
        return false;
      throw cause;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  if (existing()) return target;
  const temporary = join(directory, temporaryName(name, randomUUID()));
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 });
    try {
      linkSync(temporary, target);
    } catch (cause) {
      if (
        !(
          cause instanceof Error &&
          'code' in cause &&
          cause.code === 'EEXIST'
        ) ||
        !existing()
      )
        throw cause;
    }
  } finally {
    rmSync(temporary, { force: true });
  }
  return target;
}
