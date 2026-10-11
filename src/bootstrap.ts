import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createConfiguration } from './modules/configuration/index.js';
import type { Configuration } from './modules/configuration/index.js';
import { createProcessScope } from './modules/processes/index.js';
import { createProjects } from './modules/projects/index.js';
import { ProjectError } from './modules/projects/index.js';
import type { Projects } from './modules/projects/index.js';
import { openDatabase } from './modules/storage/index.js';
import {
  createWorkspaces,
  WorkspaceError,
} from './modules/workspaces/index.js';

function globalDatabase() {
  return openDatabase({
    scope: 'global',
    path: join(homedir(), '.sofa', 'sofa.db'),
    busyTimeoutMs: 5000,
  });
}
/** 全局配置不依赖 Git 或项目；操作结束、异常时均关闭本次连接。 */
export function withGlobalConfiguration<T>(
  action: (configuration: Configuration) => T,
): T {
  const database = globalDatabase();
  try {
    return action(createConfiguration({ globalDatabase: database }));
  } finally {
    database.close();
  }
}
/** 项目命令也管理自己的 Git 进程范围；不创建工作流运行记录。 */
export async function withProjects<T>(
  action: (projects: Projects) => T | Promise<T>,
): Promise<T> {
  const database = globalDatabase();
  const errors: unknown[] = [];
  let scope;
  let value: T | undefined;
  try {
    scope = createProcessScope({
      database,
      runId: `project-command-${randomUUID()}`,
    });
    value = await action(
      createProjects({
        globalDatabase: database,
        workspaces: createWorkspaces({ processes: scope }),
      }),
    );
  } catch (error) {
    errors.push(error);
  } finally {
    if (scope) {
      try {
        const closed = await scope.close({ force: true });
        if (!closed.childrenExited)
          errors.push(new Error('项目命令的受管进程退出未确认'));
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      database.close();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1)
    throw new AggregateError(errors, '项目操作及收尾失败', {
      cause: errors[0],
    });
  // action 已成功完成；value 的类型取决于调用者的回调返回类型。
  return value as T;
}
export async function withConfiguration<T>(
  directory: string,
  requiredProject: boolean,
  action: (configuration: Configuration) => T,
): Promise<T> {
  try {
    return await withProjects((projects) =>
      projects.withConfiguration(directory, action),
    );
  } catch (error) {
    const workspaceError = error instanceof ProjectError ? error.cause : error;
    // 默认查询在项目外保留全局能力；已识别仓库但未初始化必须明确拒绝。
    if (
      !requiredProject &&
      workspaceError instanceof WorkspaceError &&
      workspaceError.operation === 'inspect' &&
      workspaceError.command?.result?.status === 'exited' &&
      workspaceError.command.result.exitCode === 128 &&
      /not a git repository/i.test(workspaceError.command.stderr)
    )
      return withGlobalConfiguration(action);
    if (
      workspaceError instanceof WorkspaceError &&
      workspaceError.operation === 'inspect' &&
      workspaceError.command?.result?.status === 'exited' &&
      workspaceError.command.result.exitCode === 128 &&
      /not a git repository/i.test(workspaceError.command.stderr)
    )
      throw new ProjectError(
        'not-initialized',
        [directory],
        '项目配置需要 Git 仓库；全局配置使用 --global',
        { cause: error },
      );
    throw error;
  }
}
