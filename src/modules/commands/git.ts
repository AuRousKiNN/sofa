import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import type { CommandInput, CommandResult } from './types.js';
export type CommitResult =
  | { status: 'unchanged'; files: string[]; head?: string }
  | { status: 'committed'; files: string[]; commit: string | null };
type GitCommand = (
  input: CommandInput,
) => Promise<{ result: CommandResult; stdout: string }>;

/** 禁止 rename 合并，NUL 分隔保留空格、换行及非 ASCII 文件名。 */
export async function readChanges(
  checkout: string,
  execute: GitCommand,
): Promise<string[]> {
  async function git(args: string[]) {
    const execution = await execute({ command: 'git', args, cwd: checkout });
    if (
      execution.result.status !== 'exited' ||
      execution.result.exitCode !== 0 ||
      execution.result.cleanupErrors.length
    )
      throw new Error(
        `无法读取工作区状态：${execution.result.error ?? execution.result.exitCode}`,
      );
    return readFileSync(execution.stdout, 'utf8');
  }
  const status = await git([
    '--no-optional-locks',
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--ignore-submodules=none',
    '--no-renames',
  ]);
  if (!status) return [];
  // porcelain 路径相对仓库根目录，转换为相对 checkout 后再校验保护边界。
  const prefix = (await git(['rev-parse', '--show-prefix'])).replace(/\n$/, '');
  return status
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      if (entry.length < 4 || entry[2] !== ' ')
        throw new Error('Git 工作区状态格式无效');
      return relative(prefix || '.', entry.slice(3));
    });
}

/** 宿主校验 Git 检出的全部变化路径，再统一暂存和提交。 */
export async function commitFiles(
  checkout: string,
  message: string,
  execute: GitCommand,
  validate: (paths: string[]) => void,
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
  const files = await readChanges(checkout, execute);
  validate(files);
  let result: CommitResult = { status: 'unchanged', files };
  if (files.length) {
    await git(['add', '--all']);
    const diff = await git(['diff', '--cached', '--quiet'], [0, 1]);
    if (diff.code !== 0) {
      await git(['commit', '-m', message]);
      result = { status: 'committed', files, commit: null };
      observe(result);
      result = {
        status: 'committed',
        files,
        commit: await readHead(checkout, execute),
      };
    }
  }
  if (result.status === 'unchanged')
    result.head = await readHead(checkout, execute);
  observe(result);
  return result;
}

/** 通过当前执行范围读取 HEAD 提交。 */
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
    throw new Error('无法取得 Git HEAD');
  const head = readFileSync(stdout, 'utf8').trim();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head))
    throw new Error('Git HEAD 不是 commit SHA');
  return head;
}

export async function resolveReviewBase(
  checkout: string,
  reference: string,
  head: string,
  execute: GitCommand,
): Promise<{ sha: string } | { error: string }> {
  if (!/^[0-9a-f]{4,64}$/i.test(reference))
    return { error: '需要完整提交 SHA 或至少 4 位十六进制的短 SHA' };

  async function git(args: string[]) {
    const { result, stdout } = await execute({
      command: 'git',
      args,
      cwd: checkout,
    });
    if (
      result.status !== 'exited' ||
      result.exitCode !== 0 ||
      result.cleanupErrors.length
    )
      throw new Error(
        `无法验证审查基准：git ${args[0]}；${result.error ?? result.exitCode}`,
      );
    return readFileSync(stdout, 'utf8').trim();
  }

  // 只匹配对象 ID，避免把纯十六进制的分支名或标签名当成提交。
  const sha = await git([
    'rev-parse',
    `--disambiguate=${reference.toLowerCase()}`,
  ]);
  if (!sha) return { error: '找不到该 SHA 对应的 Git 对象' };
  if (sha.includes('\n')) return { error: '短 SHA 有歧义' };
  if ((await git(['cat-file', '-t', sha])) !== 'commit')
    return { error: '该 SHA 对应的 Git 对象不是提交' };
  if (!(await isCommitAncestor(checkout, sha, head, execute)))
    return { error: '提交必须是启动 HEAD 的祖先或 HEAD 本身' };
  return { sha };
}

export async function isCommitAncestor(
  checkout: string,
  ancestor: string,
  commit: string,
  execute: GitCommand,
): Promise<boolean> {
  const { result } = await execute({
    command: 'git',
    args: ['merge-base', '--is-ancestor', ancestor, commit],
    cwd: checkout,
  });
  if (
    result.status !== 'exited' ||
    (result.exitCode !== 0 && result.exitCode !== 1) ||
    result.cleanupErrors.length
  )
    throw new Error(
      `无法核对提交祖先关系 ${ancestor} → ${commit}：${result.error ?? result.exitCode}`,
    );
  return result.exitCode === 0;
}
