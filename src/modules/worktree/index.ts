import {
  constants,
  copyFileSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { createCommandScope } from '../commands/index.js';
import type { CommandInput } from '../commands/index.js';
import { InputError, loadConfiguration } from '../settings/index.js';

export interface WorktreeResult {
  status: 'ready';
  project: string;
  branch: string;
  source: string;
  mainWorktree: string;
  path: string;
  head: string;
}

/** 仅规范化已存在的父路径，目标是否可用仍由项目命令决定。 */
function absoluteTarget(path: string): string {
  let parent = dirname(path);
  while (true) {
    try {
      return resolve(realpathSync(parent), relative(parent, path));
    } catch {
      const next = dirname(parent);
      if (next === parent) return path;
      parent = next;
    }
  }
}

/** 显式请求项目命令创建工作树；不创建运行，也不执行工作流。 */
export async function createWorktree(options: {
  directory?: string;
  branch: string;
  path?: string;
  signal?: AbortSignal;
}): Promise<WorktreeResult> {
  const temporary = mkdtempSync(join(tmpdir(), 'sofa-worktree-'));
  const scope = createCommandScope(
    options.signal ?? new AbortController().signal,
  );
  let ordinal = 0;
  let source = resolve(options.directory ?? '.');
  let outcome: { result: WorktreeResult } | { cause: unknown };
  async function execute(input: CommandInput) {
    const prefix = join(temporary, String(++ordinal));
    const stdout = `${prefix}.stdout`,
      stderr = `${prefix}.stderr`;
    const result = await scope.execute(input, { stdout, stderr });
    return { result, stdout, stderr };
  }
  async function git(args: string[], cwd = source, allowed = [0]) {
    const { result, stdout, stderr } = await execute({
      command: 'git',
      args,
      cwd,
    });
    if (
      result.status !== 'exited' ||
      !allowed.includes(result.exitCode ?? -1) ||
      result.cleanupErrors.length
    )
      throw new InputError(
        `Git 操作失败（${args[0]}）：${readFileSync(stderr, 'utf8').trim() || result.error || result.exitCode}`,
      );
    return { code: result.exitCode, text: readFileSync(stdout, 'utf8') };
  }
  try {
    source = (await git(['rev-parse', '--show-toplevel'])).text.trimEnd();
    const configuration = loadConfiguration(source);
    const project = configuration.project;
    if (project === null)
      throw new InputError('创建工作树必须在 sofa.json 中声明 project');
    const creation = configuration.worktree?.create;
    if (!creation)
      throw new InputError('创建工作树必须配置 worktree.create 命令');
    if (!options.branch || options.branch.includes('\0'))
      throw new InputError('分支名无效');
    if (
      options.path !== undefined &&
      (!options.path.trim() || options.path.includes('\0'))
    )
      throw new InputError('工作树目标目录不可用：--path 必须是非空路径');
    if (options.path === undefined && project.includes('/'))
      throw new InputError('project 含斜杠时必须使用 --path 指定目标目录');
    const listing = (await git(['worktree', 'list', '--porcelain', '-z'])).text;
    const first = listing.split('\0')[0];
    if (!first?.startsWith('worktree '))
      throw new InputError('无法定位 Git 主工作树');
    const mainWorktree = first.slice('worktree '.length);
    const path = absoluteTarget(
      options.path === undefined
        ? join(dirname(mainWorktree), `${project}-worktrees`, options.branch)
        : resolve(source, options.path),
    );
    const localConfiguration =
      (
        await git(
          ['check-ignore', '--quiet', '--', 'sofa.json'],
          source,
          [0, 1],
        )
      ).code === 0;
    const args = creation.args.map((arg) =>
      arg === '{branch}' ? options.branch : arg === '{path}' ? path : arg,
    );
    let head: string;
    try {
      const { result, stderr } = await execute({
        command: creation.command,
        args,
        cwd: source,
      });
      if (
        result.status !== 'exited' ||
        result.exitCode !== 0 ||
        result.cleanupErrors.length
      )
        throw new Error(
          [
            `退出状态 ${result.exitCode ?? '不可用'}`,
            result.signal,
            result.error,
            readFileSync(stderr, 'utf8').trim(),
            ...result.cleanupErrors,
          ]
            .filter(Boolean)
            .join('；'),
        );
    } catch (cause) {
      throw new Error(
        `工作树项目创建命令失败（worktree.create）：${path}；${String(cause)}；已保留现场`,
        { cause },
      );
    }
    try {
      const registered = (
        await git(['worktree', 'list', '--porcelain', '-z'])
      ).text
        .split('\0')
        .some((field) => field === `worktree ${path}`);
      if (!registered) throw new Error('目标未登记为 Git 工作树');
      if (realpathSync(path) !== path)
        throw new Error('目标的真实路径与请求路径不同');
      const targetRoot = (
        await git(['rev-parse', '--show-toplevel'], path)
      ).text.trimEnd();
      if (targetRoot !== path)
        throw new Error('目标不是请求路径处的工作树根目录');
      const sourceRepository = (
        await git(['rev-parse', '--path-format=absolute', '--git-common-dir'])
      ).text.trimEnd();
      const targetRepository = (
        await git(
          ['rev-parse', '--path-format=absolute', '--git-common-dir'],
          path,
        )
      ).text.trimEnd();
      if (realpathSync(sourceRepository) !== realpathSync(targetRepository))
        throw new Error('目标不属于来源仓库');
      const branch = (
        await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], path)
      ).text.trimEnd();
      if (branch !== options.branch)
        throw new Error(`目标分支不一致：${branch}`);
      head = (await git(['rev-parse', 'HEAD'], path)).text.trimEnd();
    } catch (cause) {
      throw new Error(
        `工作树结果核对失败：${path}；${String(cause)}；已保留现场`,
        { cause },
      );
    }
    try {
      const targetConfiguration = join(path, 'sofa.json');
      if (!lstatSync(targetConfiguration, { throwIfNoEntry: false })) {
        if (!localConfiguration)
          throw new Error('目标缺少 sofa.json，且来源配置未被 Git 忽略');
        copyFileSync(
          configuration.path,
          targetConfiguration,
          constants.COPYFILE_EXCL,
        );
      }
      const loaded = loadConfiguration(path);
      if (loaded.project !== project)
        throw new Error(`目标 project 与来源不一致：${loaded.project}`);
    } catch (cause) {
      throw new Error(
        `工作树配置准备或校验失败：${path}；${String(cause)}；已保留现场`,
        { cause },
      );
    }
    outcome = {
      result: {
        status: 'ready',
        project,
        branch: options.branch,
        source,
        mainWorktree,
        path,
        head,
      },
    };
  } catch (cause) {
    outcome = { cause };
  }
  let errors: string[];
  try {
    errors = await scope.close();
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  if (errors.length)
    throw new AggregateError(
      [...('cause' in outcome ? [outcome.cause] : []), ...errors],
      '工作树命令收尾失败',
    );
  if ('cause' in outcome) throw outcome.cause;
  return outcome.result;
}
