import { readFileSync } from 'node:fs';
import type { CommandInput, CommandResult } from './types.js';
export type CommitResult =
  | { status: 'unchanged'; files: string[] }
  | { status: 'committed'; files: string[]; commit: string | null };
/** 调用方提供当前阶段的命令执行和观测记录；只提交选定路径。 */
export async function commitFiles(
  checkout: string,
  files: string[],
  message: string,
  execute: (
    input: CommandInput,
  ) => Promise<{ result: CommandResult; stdout: string }>,
  observe: (result: CommitResult) => void,
): Promise<CommitResult> {
  async function git(args: string[], allowed = [0]) {
    const execution = await execute({
      command: 'git',
      args: ['--literal-pathspecs', ...args],
      cwd: checkout,
    });
    if (
      execution.result.status !== 'exited' ||
      !allowed.includes(execution.result.exitCode ?? -1) ||
      execution.result.cleanupErrors.length
    )
      throw new Error(
        `Git 操作失败：${args[0]}；${execution.result.error ?? execution.result.exitCode}`,
      );
    return {
      code: execution.result.exitCode,
      text: readFileSync(execution.stdout, 'utf8').trim(),
    };
  }
  let result: CommitResult = { status: 'unchanged', files };
  if (files.length) {
    await git(['add', '--', ...files]);
    const diff = await git(
      ['diff', '--cached', '--quiet', '--', ...files],
      [0, 1],
    );
    if (diff.code !== 0) {
      await git(['commit', '--only', '-m', message, '--', ...files]);
      result = { status: 'committed', files, commit: null };
      observe(result);
      const head = await git(['rev-parse', 'HEAD']);
      result = { status: 'committed', files, commit: head.text };
    }
  }
  observe(result);
  return result;
}
