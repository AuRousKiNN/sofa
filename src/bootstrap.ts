import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createConfiguration,
  validateQualityConfiguration,
} from './modules/configuration/index.js';
import { createChecks } from './modules/checks/index.js';
import { createAgents } from './modules/agents/index.js';
import type { Configuration } from './modules/configuration/index.js';
import { createProcessScope } from './modules/processes/index.js';
import { createProjects } from './modules/projects/index.js';
import { ProjectError } from './modules/projects/index.js';
import type { Projects } from './modules/projects/index.js';
import {
  executeRun,
  prepareRunEnvironment,
  listRuns,
  getRunDetails,
} from './modules/runs/index.js';
export { readRunLogFile } from './modules/runs/index.js';
import type {
  ExecuteRunOptions,
  RunExecutionResult,
  RunEnvironment,
  RunEnvironmentOptions,
} from './modules/runs/index.js';
import {
  createWorkflows,
  parseWorkflowPublicOptions,
} from './modules/workflows/index.js';
import type { WorkflowDescriptor } from './modules/workflows/index.js';
import type { Workspaces } from './modules/workspaces/index.js';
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
async function withProjectServices<T>(
  action: (projects: Projects, workspaces: Workspaces) => T | Promise<T>,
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
    const workspaces = createWorkspaces({ processes: scope });
    value = await action(
      createProjects({ globalDatabase: database, workspaces }),
      workspaces,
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
export function withProjects<T>(
  action: (projects: Projects) => T | Promise<T>,
): Promise<T> {
  return withProjectServices(action);
}
function outsideProject(error: unknown): boolean {
  const cause = error instanceof ProjectError ? error.cause : error;
  return (
    cause instanceof WorkspaceError &&
    cause.operation === 'inspect' &&
    cause.command?.result?.status === 'exited' &&
    cause.command.result.exitCode === 128 &&
    /not a git repository/i.test(cause.command.stderr)
  );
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
    // 默认查询在项目外保留全局能力；已识别仓库但未初始化必须明确拒绝。
    if (!requiredProject && outsideProject(error))
      return withGlobalConfiguration(action);
    if (outsideProject(error))
      throw new ProjectError(
        'not-initialized',
        [directory],
        '项目配置需要 Git 仓库；全局配置使用 --global',
        { cause: error },
      );
    throw error;
  }
}
/** 列表只发现源码，不执行入口、选项声明或访问声明。 */
export async function listWorkflows(
  directory: string,
  requiredProject: boolean,
): Promise<readonly WorkflowDescriptor[]> {
  const globalDirectory = join(homedir(), '.sofa', 'workflow');
  try {
    return await withProjects(async (projects) => {
      const project = await projects.locate(directory);
      return createWorkflows({
        globalDirectory,
        projectDirectory: project.workflowsPath,
      }).list();
    });
  } catch (error) {
    if (!requiredProject && outsideProject(error))
      return createWorkflows({ globalDirectory }).list();
    throw error;
  }
}
/** 后续运行入口可在回调内使用解析结果；这里仅组装环境能力。 */
export function withRunEnvironment<T>(
  options: RunEnvironmentOptions,
  action: (environment: RunEnvironment) => T | Promise<T>,
): Promise<T> {
  return withProjectServices(async (projects, workspaces) =>
    action(
      await prepareRunEnvironment(options, {
        projects,
        workspaces,
        globalWorkflowsDirectory: join(homedir(), '.sofa', 'workflow'),
      }),
    ),
  );
}

/** 执行入口独立组装运行范围；全部收尾结束后关闭全局连接。 */
export async function executeWorkflow(
  options: ExecuteRunOptions,
): Promise<RunExecutionResult> {
  const database = globalDatabase();
  let result: RunExecutionResult | undefined;
  let failure: { readonly cause: unknown } | undefined;
  const cleanupErrors: unknown[] = [];
  try {
    result = await executeRun(options, {
      database,
      dataRoot: join(homedir(), '.sofa', 'projects'),
      globalWorkflowsDirectory: join(homedir(), '.sofa', 'workflow'),
      createServices(scope) {
        const workspaces = createWorkspaces({ processes: scope });
        return {
          agents: createAgents({ database, processes: scope, workspaces }),
          checks: createChecks({
            database,
            processes: scope,
            validateConfiguration: validateQualityConfiguration,
          }),
          workspaces,
          projects: createProjects({ globalDatabase: database, workspaces }),
        };
      },
    });
  } catch (cause) {
    failure = { cause };
  } finally {
    try {
      database.close();
    } catch (cause) {
      cleanupErrors.push(cause);
    }
  }
  if (failure) {
    if (cleanupErrors.length)
      throw new AggregateError(
        [failure.cause, ...cleanupErrors],
        '运行及连接收尾失败',
        { cause: failure.cause },
      );
    throw failure.cause;
  }
  if (!result) throw new Error('执行入口未取得运行结果');
  return {
    ...result,
    cleanupErrors: [...result.cleanupErrors, ...cleanupErrors],
  };
}

/** 查询范围由启动位置决定；--all 绕过项目定位，不改变或清理历史。 */
export async function queryRuns(
  directory: string,
  all: boolean,
  requiredProject: boolean,
) {
  let projectId: string | undefined;
  if (!all) {
    try {
      projectId = await withProjects(
        async (projects) => (await projects.locate(directory)).projectId,
      );
    } catch (cause) {
      if (requiredProject || !outsideProject(cause)) throw cause;
    }
  }
  const database = globalDatabase();
  try {
    return listRuns(database, projectId);
  } finally {
    database.close();
  }
}
/** 按运行 ID 查询，不依赖当前项目；返回值是同一短事务中的持久化快照。 */
export function queryRun(runId: string) {
  const database = globalDatabase();
  try {
    return getRunDetails(database, runId);
  } finally {
    database.close();
  }
}
/** 所选源码的帮助只加载声明，不检查质量配置或执行工作流。 */
export async function workflowHelp(
  startupDirectory: string,
  workflow: string,
  args: readonly string[],
): Promise<string> {
  const flags = parseWorkflowPublicOptions(args);
  const directory = resolve(startupDirectory, flags.cwd ?? '.');
  const globalDirectory = join(homedir(), '.sofa', 'workflow');
  try {
    return await withProjects(async (projects) => {
      const project = await projects.locate(directory);
      return (
        await createWorkflows({
          globalDirectory,
          projectDirectory: project.workflowsPath,
        }).load(workflow)
      ).help();
    });
  } catch (cause) {
    if (flags.cwd === undefined && outsideProject(cause))
      return (await createWorkflows({ globalDirectory }).load(workflow)).help();
    throw cause;
  }
}
