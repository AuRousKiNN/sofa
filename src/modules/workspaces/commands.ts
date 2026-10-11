import { ProcessOperationError } from '../processes/index.js';
import type {
  WorkspacesOptions,
  WorkspaceCommand,
  WorkspaceExecutionOptions,
} from './types.js';

export function successful(command: WorkspaceCommand): boolean {
  const result = command.result;
  return (
    command.cause === null &&
    result?.status === 'exited' &&
    result.exitCode === 0 &&
    result.signal === null &&
    result.stopReason === null &&
    result.errors.length === 0
  );
}

export function commandRunner({ processes }: WorkspacesOptions) {
  return async function execute(
    file: string,
    args: readonly string[],
    cwd: string,
    kind: 'workspace-git' | 'workspace-prepare',
    options: WorkspaceExecutionOptions,
  ): Promise<WorkspaceCommand> {
    const stdout: Buffer[] = [],
      stderr: Buffer[] = [];
    let result: WorkspaceCommand['result'] = null;
    let cause: unknown = null;
    const env = { ...process.env };
    if (kind === 'workspace-git') {
      // 仓库身份由 cwd 决定，不能被父进程的 Git 定位/索引环境覆盖。
      for (const key of [
        'GIT_DIR',
        'GIT_COMMON_DIR',
        'GIT_WORK_TREE',
        'GIT_INDEX_FILE',
        'GIT_OBJECT_DIRECTORY',
        'GIT_ALTERNATE_OBJECT_DIRECTORIES',
        'GIT_NAMESPACE',
        'GIT_CONFIG',
        'GIT_CONFIG_COUNT',
        'GIT_CONFIG_PARAMETERS',
        'GIT_CEILING_DIRECTORIES',
      ])
        delete env[key];
      env.GIT_OPTIONAL_LOCKS = '0';
      env.GIT_TERMINAL_PROMPT = '0';
    }
    try {
      const child = await processes.start({
        file,
        args,
        cwd,
        env,
        kind,
        timeoutMs:
          options.timeoutMs ?? (kind === 'workspace-git' ? 30_000 : 600_000),
        ...(options.signal ? { signal: options.signal } : {}),
        onStdout: (chunk) => stdout.push(chunk),
        onStderr: (chunk) => stderr.push(chunk),
      });
      try {
        await child.endInput();
      } catch (error) {
        cause = error;
        result = await child.terminate();
      }
      result = await child.wait();
    } catch (error) {
      cause = error;
      if (error instanceof ProcessOperationError) result = error.cleanup;
    }
    return Object.freeze({
      file,
      args: Object.freeze([...args]),
      cwd,
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
      result,
      cause,
    });
  };
}
