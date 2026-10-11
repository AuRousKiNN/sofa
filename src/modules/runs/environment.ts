import { isAbsolute, resolve } from 'node:path';
import type {
  ConfigurationObject,
  ConfigurationSnapshot,
} from '../configuration/index.js';
import type { Project, Projects } from '../projects/index.js';
import {
  createWorkflows,
  parseWorkflowPublicOptions,
  WorkflowError,
} from '../workflows/index.js';
import type { LoadedWorkflow, ParsedWorkflow } from '../workflows/index.js';
import { WorkspaceError } from '../workspaces/index.js';
import type { WorkspacePlan, Workspaces } from '../workspaces/index.js';

export interface RunEnvironmentOptions {
  readonly startupDirectory: string;
  readonly workflow: string;
  readonly args: readonly string[];
  readonly configurationParameters?: ConfigurationObject;
  /** 纯角色工作流可关闭质量预检；默认按配置合同检查质量命令。 */
  readonly requireQuality?: boolean;
  readonly signal?: AbortSignal;
}
export interface RunEnvironment {
  readonly project: Project;
  readonly configuration: ConfigurationSnapshot;
  readonly workspace: WorkspacePlan;
  readonly workflow: LoadedWorkflow;
  readonly parsed: ParsedWorkflow;
}
export interface RunEnvironmentDependencies {
  readonly projects: Pick<Projects, 'withConfiguration'>;
  readonly workspaces: Pick<Workspaces, 'plan'>;
  readonly globalWorkflowsDirectory: string;
}
/** 准入前解析，不创建运行、占用、工作树或执行准备；连接生命周期由调用方管理。 */
export async function prepareRunEnvironment(
  options: RunEnvironmentOptions,
  dependencies: RunEnvironmentDependencies,
): Promise<RunEnvironment> {
  if (
    !isAbsolute(options.startupDirectory) ||
    options.startupDirectory.includes('\0')
  )
    throw new WorkflowError(
      'options',
      options.workflow,
      null,
      '启动目录必须是绝对路径',
    );
  const initial = parseWorkflowPublicOptions(options.args);
  if (
    initial.cwd !== undefined &&
    (!initial.cwd.trim() || initial.cwd.includes('\0'))
  )
    throw new WorkflowError(
      'options',
      options.workflow,
      null,
      '--cwd 必须是有效路径',
    );
  const directory = resolve(options.startupDirectory, initial.cwd ?? '.');
  return dependencies.projects.withConfiguration(
    directory,
    async (configuration, project) => {
      const workflow = await createWorkflows({
        globalDirectory: dependencies.globalWorkflowsDirectory,
        projectDirectory: project.workflowsPath,
      }).load(options.workflow);
      const parsed = await workflow.parse(options.args);
      const snapshot = configuration.snapshot(
        options.configurationParameters ?? {},
        {
          requireQuality: options.requireQuality ?? true,
        },
      );
      const common = {
        startupDirectory: options.startupDirectory,
        ...(options.signal ? { signal: options.signal } : {}),
        mainWorkspacePath: project.mainWorkspacePath,
        ...(parsed.publicOptions.cwd !== undefined
          ? { cwd: parsed.publicOptions.cwd }
          : {}),
      };
      const flags = parsed.publicOptions;
      const workspace = await dependencies.workspaces
        .plan(
          flags.newWorktree
            ? {
                ...common,
                mode: 'new',
                ...(flags.base !== undefined ? { base: flags.base } : {}),
                ...(flags.branch !== undefined ? { branch: flags.branch } : {}),
                ...(flags.worktreeDir !== undefined
                  ? { directory: flags.worktreeDir }
                  : {}),
              }
            : { ...common, mode: 'existing' },
        )
        .catch((cause: unknown) => {
          if (cause instanceof WorkspaceError)
            throw new WorkflowError(
              'options',
              options.workflow,
              null,
              cause.message,
              { cause },
            );
          throw cause;
        });
      return Object.freeze({
        project,
        configuration: snapshot,
        workspace,
        workflow,
        parsed,
      });
    },
  );
}
