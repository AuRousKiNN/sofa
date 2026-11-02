import {
  accessSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import {
  createCommandScope,
  readChanges,
  readHead,
} from '../commands/index.js';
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

/** 创建前检查整个路径；不存在的目标使用最近的真实父目录定位。 */
function prepareTarget(
  path: string,
  worktrees: string[],
  ignoreCase: boolean,
): string {
  try {
    let parent = path;
    while (true) {
      try {
        const entry = lstatSync(parent);
        if (!statSync(parent).isDirectory()) throw new Error('路径不是目录');
        if (
          parent === path &&
          (entry.isSymbolicLink() || readdirSync(path).length)
        )
          throw new Error('目标已存在且不是空目录，或是符号链接');
        break;
      } catch (cause) {
        if (!(
          cause instanceof Error &&
          'code' in cause &&
          cause.code === 'ENOENT'
        ))
          throw cause;
        // 悬空链接本身存在，不能继续向上寻找可写目录。
        if (lstatSync(parent, { throwIfNoEntry: false })) throw cause;
        const next = dirname(parent);
        if (next === parent) throw cause;
        parent = next;
      }
    }
    accessSync(parent, constants.W_OK | constants.X_OK);
    const actual = resolve(realpathSync(parent), relative(parent, path));
    // Git 的 fspathcmp 按 core.ignorecase 折叠 ASCII 大小写，不折叠 Unicode。
    const key = (value: string) =>
      ignoreCase
        ? value.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
        : value;
    if (worktrees.some((registered) => key(registered) === key(actual)))
      throw new Error('目标已登记为 Git 工作树');
    return actual;
  } catch (cause) {
    throw new InputError(`工作树目标目录不可用：${path}`, { cause });
  }
}

/** 显式准备独立工作树；不创建运行，也不执行工作流。 */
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
  async function git(args: string[], allowed = [0]) {
    const { result, stdout, stderr } = await execute({
      command: 'git',
      args,
      cwd: source,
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
    source = (await git(['rev-parse', '--show-toplevel'])).text.replace(
      /\n$/,
      '',
    );
    const configuration = loadConfiguration(source);
    const project = configuration.project;
    if (project === null)
      throw new InputError('创建工作树必须在 sofa.json 中声明 project');
    if ((await readChanges(source, execute)).length)
      throw new InputError('工作区不干净，请先处理已有改动');
    if (!options.branch || options.branch.includes('\0'))
      throw new InputError('分支名无效');
    const checked = await git(
      ['check-ref-format', '--branch', options.branch],
      [0, 1, 128],
    );
    if (
      checked.code !== 0 ||
      checked.text.replace(/\n$/, '') !== options.branch
    )
      throw new InputError(`分支名无效：${options.branch}`);
    const branches = (
      await git(['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/'])
    ).text.split('\n');
    if (branches.includes(options.branch))
      throw new InputError(`分支已存在：${options.branch}`);
    if (
      branches.some(
        (branch) =>
          branch.startsWith(`${options.branch}/`) ||
          options.branch.startsWith(`${branch}/`),
      )
    )
      throw new InputError(`分支名与已有分支层级冲突：${options.branch}`);
    const listing = (await git(['worktree', 'list', '--porcelain', '-z'])).text;
    const first = listing.split('\0')[0];
    if (!first?.startsWith('worktree '))
      throw new InputError('无法定位 Git 主工作树');
    const mainWorktree = first.slice('worktree '.length);
    if (options.path === undefined && project.includes('/'))
      throw new InputError('project 含斜杠时必须使用 --path 指定目标目录');
    if (
      options.path !== undefined &&
      (!options.path.trim() || options.path.includes('\0'))
    )
      throw new InputError('工作树目标目录不可用：--path 必须是非空路径');
    const target =
      options.path === undefined
        ? join(dirname(mainWorktree), `${project}-worktrees`, options.branch)
        : resolve(source, options.path);
    const worktrees = listing
      .split('\0')
      .filter((field) => field.startsWith('worktree '))
      .map((field) => field.slice('worktree '.length));
    const ignoreCase = await git(
      ['config', '--bool', '--get', 'core.ignorecase'],
      [0, 1],
    );
    const path = prepareTarget(
      target,
      worktrees,
      ignoreCase.text.trim() === 'true',
    );
    const head = await readHead(source, execute);
    const localConfiguration =
      (await git(['check-ignore', '--quiet', '--', 'sofa.json'], [0, 1]))
        .code === 0;
    await git(['worktree', 'add', '-b', options.branch, '--', path, head]);
    if (localConfiguration) {
      try {
        copyFileSync(
          configuration.path,
          join(path, 'sofa.json'),
          constants.COPYFILE_EXCL,
        );
      } catch (cause) {
        throw new Error(
          `工作树配置准备失败：${path}；已保留工作树和分支 ${options.branch}`,
          { cause },
        );
      }
    }
    if (configuration.worktree?.afterCreate) {
      try {
        const { result, stderr } = await execute({
          ...configuration.worktree.afterCreate,
          cwd: path,
          env: {
            SOFA_SOURCE_CHECKOUT: source,
            SOFA_MAIN_WORKTREE: mainWorktree,
            SOFA_NEW_WORKTREE: path,
          },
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
          `工作树项目初始化失败（worktree.afterCreate）：${path}；${String(cause)}；已保留工作树和分支 ${options.branch}`,
          { cause },
        );
      }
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
