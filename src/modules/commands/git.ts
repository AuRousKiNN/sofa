import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
  // 多轮实施中，新建后又删除的文件已没有待交付内容；已跟踪删除仍需提交。
  const selected: string[] = [],
    stageable: string[] = [];
  for (const path of [...new Set(files)]) {
    if (existsSync(resolve(checkout, path))) {
      selected.push(path);
      stageable.push(path);
      continue;
    }
    const tracked = await git(
      ['ls-files', '--error-unmatch', '--', path],
      [0, 1],
    );
    if (tracked.code === 0) {
      selected.push(path);
      stageable.push(path);
    } else {
      const staged = await git(['diff', '--cached', '--name-only', '--', path]);
      if (staged.text) selected.push(path);
    }
  }
  let result: CommitResult = { status: 'unchanged', files: selected };
  if (selected.length) {
    if (stageable.length) await git(['add', '--', ...stageable]);
    const diff = await git(
      ['diff', '--cached', '--quiet', '--', ...selected],
      [0, 1],
    );
    if (diff.code !== 0) {
      await git(['commit', '--only', '-m', message, '--', ...selected]);
      result = { status: 'committed', files: selected, commit: null };
      observe(result);
      const head = await git(['rev-parse', 'HEAD']);
      result = { status: 'committed', files: selected, commit: head.text };
    }
  }
  observe(result);
  return result;
}

/** 固定实施前的提交；通过当前执行范围记录并等待 Git 命令。 */
export async function readHead(
  checkout: string,
  execute: (
    input: CommandInput,
  ) => Promise<{ result: CommandResult; stdout: string }>,
): Promise<string> {
  const { result, stdout } = await execute({
    command: 'git',
    args: ['rev-parse', '--verify', 'HEAD^{commit}'],
    cwd: checkout,
  });
  if (
    result.status !== 'exited' ||
    result.exitCode !== 0 ||
    result.cleanupErrors.length
  )
    throw new Error('无法取得实施前的 Git HEAD');
  const head = readFileSync(stdout, 'utf8').trim();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head))
    throw new Error('Git HEAD 不是 commit SHA');
  return head;
}
