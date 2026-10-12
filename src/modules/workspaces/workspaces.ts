import { randomUUID } from 'node:crypto';
import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { createProtection } from './protection.js';
import { commandRunner, successful } from './commands.js';
import { WorkspaceError } from './types.js';
import type {
  Workspaces,
  WorkspacesOptions,
  WorkspaceCommand,
  WorkspaceExecutionOptions,
  WorkspaceIdentity,
  ProjectWorkspace,
  WorkspacePlan,
  WorkspacePlanOptions,
} from './types.js';

function absent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function text(value: string, label: string): void {
  if (!value.trim() || value.includes('\0'))
    throw new TypeError(`${label} 不能为空或包含 NUL`);
}

function absolute(path: string): void {
  text(path, '路径');
  if (!isAbsolute(path)) throw new TypeError('路径必须是绝对路径');
}

/** 尚未创建的目标沿最近已存在的祖先 realpath；不创建任何目录。 */
async function canonical(path: string): Promise<string> {
  try {
    await lstat(path);
  } catch (error) {
    if (!absent(error)) throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await canonical(parent), basename(path));
  }
  // dangling symlink 是已有冲突，不能当作一个缺失路径穿过。
  return realpath(path);
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (absent(error)) return false;
    throw error;
  }
}

function output(command: WorkspaceCommand): string {
  return command.stdout.replace(/\n$/, '');
}

export function createWorkspaces(options: WorkspacesOptions): Workspaces {
  const execute = commandRunner(options);
  const plans = new WeakSet<WorkspacePlan>();

  async function git(
    args: readonly string[],
    cwd: string,
    operation: WorkspaceError['operation'],
    execution: WorkspaceExecutionOptions,
    commands?: WorkspaceCommand[],
  ): Promise<WorkspaceCommand> {
    const command = await execute('git', args, cwd, 'workspace-git', execution);
    commands?.push(command);
    if (!successful(command))
      throw new WorkspaceError(
        operation,
        cwd,
        command.stderr.trim() || 'Git 命令未正常完成',
        command,
        { cause: command.cause ?? command.result },
      );
    return command;
  }

  async function identify(
    directory: string,
    execution: WorkspaceExecutionOptions,
    commands?: WorkspaceCommand[],
  ): Promise<WorkspaceIdentity> {
    absolute(directory);
    const cwd = await realpath(directory);
    if (!(await stat(cwd)).isDirectory())
      throw new TypeError('工作区选择必须是目录');
    const root = output(
      await git(
        ['rev-parse', '--path-format=absolute', '--show-toplevel'],
        cwd,
        'inspect',
        execution,
        commands,
      ),
    );
    const common = output(
      await git(
        ['rev-parse', '--path-format=absolute', '--git-common-dir'],
        cwd,
        'inspect',
        execution,
        commands,
      ),
    );
    return Object.freeze({
      workspacePath: await realpath(root),
      commonDirectory: await realpath(common),
    });
  }

  async function inspect(
    directory: string,
    execution: WorkspaceExecutionOptions = {},
  ) {
    try {
      return await identify(directory, execution);
    } catch (cause) {
      if (cause instanceof WorkspaceError) throw cause;
      throw new WorkspaceError(
        'inspect',
        directory,
        '无法识别 Git 工作树',
        null,
        { cause },
      );
    }
  }

  async function inspectProject(
    directory: string,
    execution: WorkspaceExecutionOptions = {},
  ): Promise<ProjectWorkspace> {
    const selected = await inspect(directory, execution);
    const list = await git(
      ['worktree', 'list', '--porcelain', '-z'],
      selected.workspacePath,
      'inspect',
      execution,
    );
    const mainField = list.stdout.split('\0')[0];
    if (!mainField?.startsWith('worktree '))
      throw new WorkspaceError('inspect', directory, '缺少主工作树');
    const main = await inspect(mainField.slice(9), execution);
    if (main.commonDirectory !== selected.commonDirectory)
      throw new WorkspaceError('inspect', directory, '主工作树的仓库身份不符');
    const tracked: string[] = [];
    for (const root of new Set([main.workspacePath, selected.workspacePath])) {
      const files = await git(
        ['ls-files', '--cached', '-z', '--', '.sofa'],
        root,
        'inspect',
        execution,
      );
      for (const path of files.stdout.split('\0'))
        if (path) tracked.push(join(root, path));
    }
    let installation;
    try {
      installation = await lstat(join(main.workspacePath, '.sofa'));
    } catch (error) {
      if (!absent(error)) throw error;
    }
    // 文件/符号链接冲突由 projects 列出；Git 不能穿过它们检查子路径。
    if (
      installation &&
      (!installation.isDirectory() || installation.isSymbolicLink())
    )
      return Object.freeze({
        ...selected,
        mainWorkspacePath: main.workspacePath,
        excludePath: join(selected.commonDirectory, 'info', 'exclude'),
        installationIgnored: false,
        trackedInstallationPaths: Object.freeze(tracked),
      });
    const ignored = await execute(
      'git',
      [
        'check-ignore',
        '--no-index',
        '--',
        '.sofa/project.db',
        '.sofa/workflows',
        '.sofa/indexes',
      ],
      main.workspacePath,
      'workspace-git',
      execution,
    );
    if (
      !successful(ignored) &&
      !(
        ignored.cause === null &&
        ignored.result?.status === 'exited' &&
        ignored.result.exitCode === 1 &&
        ignored.result.stopReason === null &&
        ignored.result.errors.length === 0
      )
    )
      throw new WorkspaceError(
        'inspect',
        directory,
        '无法核查共享安装的 Git 排除规则',
        ignored,
      );
    return Object.freeze({
      ...selected,
      installationIgnored:
        ignored.stdout.split('\n').filter(Boolean).length === 3,
      mainWorkspacePath: main.workspacePath,
      excludePath: join(selected.commonDirectory, 'info', 'exclude'),
      trackedInstallationPaths: Object.freeze(tracked),
    });
  }

  async function branchConflicts(
    branch: string,
    cwd: string,
    execution: WorkspaceExecutionOptions,
    commands?: WorkspaceCommand[],
  ) {
    const command = await git(
      ['for-each-ref', '--format=%(refname)', 'refs/heads'],
      cwd,
      'plan',
      execution,
      commands,
    );
    const target = `refs/heads/${branch}`;
    return command.stdout.split('\n').some((ref) => {
      return (
        ref !== '' &&
        (ref === target ||
          ref.startsWith(`${target}/`) ||
          target.startsWith(`${ref}/`))
      );
    });
  }

  async function targetAvailable(
    path: string,
    cwd: string,
    execution: WorkspaceExecutionOptions,
    commands?: WorkspaceCommand[],
  ) {
    if (await exists(path))
      throw new WorkspaceError('plan', path, '目标路径已存在');
    const list = await git(
      ['worktree', 'list', '--porcelain', '-z'],
      cwd,
      'plan',
      execution,
      commands,
    );
    for (const field of list.stdout.split('\0')) {
      if (
        field.startsWith('worktree ') &&
        (await canonical(field.slice(9))) === path
      )
        throw new WorkspaceError('plan', path, '目标路径已有工作树登记');
    }
  }

  async function plan(input: WorkspacePlanOptions): Promise<WorkspacePlan> {
    try {
      absolute(input.startupDirectory);
      absolute(input.mainWorkspacePath);
      if (input.cwd !== undefined) text(input.cwd, 'cwd');
      const startupDirectory = await realpath(input.startupDirectory);
      const selected = await inspect(
        resolve(startupDirectory, input.cwd ?? '.'),
        input,
      );
      const main = await inspect(input.mainWorkspacePath, input);
      if (main.commonDirectory !== selected.commonDirectory)
        throw new WorkspaceError(
          'plan',
          main.workspacePath,
          '主工作区与所选工作树不属于同一个仓库',
        );
      const context = {
        startupDirectory,
        mainWorkspacePath: main.workspacePath,
        selected,
      };
      let planned: WorkspacePlan;
      if (input.mode === 'existing') {
        if ('base' in input || 'branch' in input || 'directory' in input)
          throw new TypeError('起点、分支和目录仅用于新建模式');
        planned = {
          ...context,
          mode: 'existing',
          workspacePath: selected.workspacePath,
        };
      } else {
        const base = input.base ?? 'HEAD';
        text(base, 'Git 起点');
        const baseCommit = output(
          await git(
            ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`],
            selected.workspacePath,
            'plan',
            input,
          ),
        );
        let branch = input.branch ?? `sofa-worktree-${randomUUID()}`;
        text(branch, '分支');
        if (branch.startsWith('-') || branch === 'HEAD')
          throw new TypeError('无效新分支名');
        await git(
          ['check-ref-format', `refs/heads/${branch}`],
          selected.workspacePath,
          'plan',
          input,
        );
        while (await branchConflicts(branch, selected.workspacePath, input)) {
          if (input.branch !== undefined)
            throw new WorkspaceError(
              'plan',
              selected.workspacePath,
              `分支已存在：${branch}`,
            );
          branch = `sofa-worktree-${randomUUID()}`;
        }
        if (input.directory !== undefined) text(input.directory, '工作树目录');
        const target =
          input.directory === undefined
            ? join(
                dirname(main.workspacePath),
                `${basename(main.workspacePath)}.worktrees`,
                branch.replaceAll('/', '-'),
              )
            : resolve(startupDirectory, input.directory);
        const workspacePath = await canonical(target);
        await targetAvailable(workspacePath, selected.workspacePath, input);
        planned = {
          ...context,
          mode: 'new',
          workspacePath,
          baseCommit,
          branch,
        };
      }
      plans.add(planned);
      return Object.freeze(planned);
    } catch (cause) {
      if (cause instanceof WorkspaceError) throw cause;
      throw new WorkspaceError(
        'plan',
        input.startupDirectory,
        '工作区规划失败',
        null,
        { cause },
      );
    }
  }

  async function materialize(
    planned: WorkspacePlan,
    execution: WorkspaceExecutionOptions & {
      readonly prepare?: readonly (readonly string[])[];
    } = {},
  ) {
    if (!plans.has(planned))
      throw new TypeError('必须使用本工作区能力生成的原始计划');
    const commands: WorkspaceCommand[] = [];
    let stage: 'create' | 'prepare' = 'create';
    try {
      if (planned.mode === 'existing') {
        const workspace = await identify(
          planned.workspacePath,
          execution,
          commands,
        );
        if (
          workspace.workspacePath !== planned.workspacePath ||
          workspace.commonDirectory !== planned.selected.commonDirectory
        )
          throw new Error('已有工作树的仓库身份已改变');
        return { status: 'ready' as const, plan: planned, workspace, commands };
      }
      // 先检查所有 argv，避免创建后才发现准备配置无效。
      const prepare = (execution.prepare ?? []).map((argv) => {
        if (
          !argv.length ||
          !argv[0]?.trim() ||
          argv.some((arg) => arg.includes('\0'))
        )
          throw new TypeError('准备命令必须包含程序名，且参数不能包含 NUL');
        return [...argv];
      });
      const source = await identify(
        planned.selected.workspacePath,
        execution,
        commands,
      );
      if (source.commonDirectory !== planned.selected.commonDirectory)
        throw new Error('所选工作树的仓库身份已改变');
      if ((await canonical(planned.workspacePath)) !== planned.workspacePath)
        throw new Error('目标路径的实际位置已改变');
      await targetAvailable(
        planned.workspacePath,
        source.workspacePath,
        execution,
        commands,
      );
      if (
        await branchConflicts(
          planned.branch,
          source.workspacePath,
          execution,
          commands,
        )
      )
        throw new Error(`分支已存在：${planned.branch}`);
      await git(
        [
          'worktree',
          'add',
          '-b',
          planned.branch,
          '--',
          planned.workspacePath,
          planned.baseCommit,
        ],
        source.workspacePath,
        'create',
        execution,
        commands,
      );
      const workspace = await identify(
        planned.workspacePath,
        execution,
        commands,
      );
      if (
        workspace.workspacePath !== planned.workspacePath ||
        workspace.commonDirectory !== source.commonDirectory
      )
        throw new Error('创建后的工作树身份与计划不一致');
      stage = 'prepare';
      for (const argv of prepare) {
        const [file, ...args] = argv;
        // 上述 argv 校验保证程序名存在。
        if (file === undefined) throw new TypeError('缺少准备程序');
        const command = await execute(
          file,
          args,
          workspace.workspacePath,
          'workspace-prepare',
          execution,
        );
        commands.push(command);
        if (!successful(command))
          throw new WorkspaceError(
            'prepare',
            planned.workspacePath,
            command.stderr.trim() || '准备命令未正常完成',
            command,
            { cause: command.cause ?? command.result },
          );
      }
      return { status: 'ready' as const, plan: planned, workspace, commands };
    } catch (cause) {
      const error =
        cause instanceof WorkspaceError &&
        cause.operation === stage &&
        cause.path === planned.workspacePath
          ? cause
          : new WorkspaceError(
              stage,
              planned.workspacePath,
              '工作区操作失败，保留现场',
              cause instanceof WorkspaceError ? cause.command : null,
              { cause },
            );
      return {
        status: 'failed' as const,
        plan: planned,
        stage,
        error,
        commands,
      };
    }
  }

  return {
    async changes(workspacePath, base, execution = {}) {
      absolute(workspacePath);
      const baseline = output(
        await git(['rev-parse', 'HEAD'], workspacePath, 'changes', execution),
      );
      const from = base ?? baseline;
      if (!/^[a-f0-9]{40,64}$/.test(from))
        throw new TypeError('差异基线必须是完整提交 SHA');
      const tracked = await git(
        ['diff', '--name-only', '-z', from, '--'],
        workspacePath,
        'changes',
        execution,
      );
      const untracked = await git(
        ['ls-files', '--others', '--exclude-standard', '-z'],
        workspacePath,
        'changes',
        execution,
      );
      const diff = await git(
        ['diff', from, '--'],
        workspacePath,
        'changes',
        execution,
      );
      return {
        baseline,
        base: from,
        changedFiles: [
          ...new Set(
            (tracked.stdout + untracked.stdout).split('\0').filter(Boolean),
          ),
        ],
        diff: diff.stdout,
      };
    },
    async commit(workspacePath, message, paths, execution = {}) {
      absolute(workspacePath);
      text(message, '提交信息');
      const changed: string[] = [];
      for (const path of new Set(paths)) {
        if (
          !path ||
          path.includes('\0') ||
          isAbsolute(path) ||
          path.split('/').some((part) => !part || part === '.' || part === '..')
        )
          throw new TypeError('提交路径必须是工作区相对路径');
        const status = await git(
          ['--literal-pathspecs', 'status', '--porcelain', '-z', '--', path],
          workspacePath,
          'commit',
          execution,
        );
        if (status.stdout) changed.push(path);
      }
      if (changed.length) {
        await git(
          ['--literal-pathspecs', 'add', '-A', '--', ...changed],
          workspacePath,
          'commit',
          execution,
        );
        await git(
          [
            '--literal-pathspecs',
            'commit',
            '--only',
            '-m',
            message,
            '--',
            ...changed,
          ],
          workspacePath,
          'commit',
          execution,
        );
      }
      return output(
        await git(['rev-parse', 'HEAD'], workspacePath, 'commit', execution),
      );
    },
    inspect,
    inspectProject,
    plan,
    materialize,
    async protect(input) {
      const workspace = await inspect(input.workspacePath);
      return createProtection(
        { ...input, workspacePath: workspace.workspacePath },
        async (args) =>
          (await git(args, workspace.workspacePath, 'protect', {})).stdout,
      );
    },
  };
}
