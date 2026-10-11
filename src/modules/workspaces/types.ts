import type { CommandResult, ProcessScope } from '../processes/index.js';

export interface WorkspaceIdentity {
  /** realpath 后的工作树根目录，用于执行位置及资源占用身份。 */
  readonly workspacePath: string;
  /** realpath 后的 Git 公共目录，用于识别同一个本地仓库。 */
  readonly commonDirectory: string;
}

export interface ProjectWorkspace extends WorkspaceIdentity {
  /** Git worktree list 的主工作树；初始化始终落在该位置。 */
  readonly mainWorkspacePath: string;
  readonly excludePath: string;
  readonly installationIgnored: boolean;
  /** 主工作树与所选工作树中已跟踪的共享安装路径。 */
  readonly trackedInstallationPaths: readonly string[];
}

export interface WorkspaceExecutionOptions {
  readonly signal?: AbortSignal;
  /** 每条命令的超时；默认 Git 30 秒，准备命令 10 分钟。 */
  readonly timeoutMs?: number;
}

export type WorkspacePlanOptions = WorkspaceExecutionOptions & {
  /** 原始启动目录，必须绝对；不随 cwd 或新工作树改变。 */
  readonly startupDirectory: string;
  /** 由 projects 定位的共享安装主工作区，必须绝对。 */
  readonly mainWorkspacePath: string;
  /** 相对于 startupDirectory；允许指向已有工作树的子目录。 */
  readonly cwd?: string;
} & (
    | { readonly mode: 'existing' }
    | {
        readonly mode: 'new';
        readonly base?: string;
        readonly branch?: string;
        /** 相对于 startupDirectory。 */
        readonly directory?: string;
      }
  );

interface PlanContext {
  readonly startupDirectory: string;
  readonly mainWorkspacePath: string;
  readonly selected: WorkspaceIdentity;
  readonly workspacePath: string;
}

/** 计划被冻结；新工作树的起点固定为规划时解析的提交。 */
export type WorkspacePlan = PlanContext &
  (
    | { readonly mode: 'existing' }
    | {
        readonly mode: 'new';
        readonly baseCommit: string;
        readonly branch: string;
      }
  );

export interface WorkspaceCommand {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly stdout: string;
  readonly stderr: string;
  /** 未能启动时沿用 processes 的 cleanup 结果；没有证据时为 null。 */
  readonly result: CommandResult | null;
  readonly cause: unknown;
}

export class WorkspaceError extends Error {
  constructor(
    readonly operation: 'inspect' | 'plan' | 'create' | 'prepare',
    readonly path: string,
    message: string,
    readonly command: WorkspaceCommand | null = null,
    options?: ErrorOptions,
  ) {
    super(`工作区 ${operation}（${path}）：${message}`, options);
    this.name = 'WorkspaceError';
  }
}

export type WorkspaceMaterialization = {
  readonly plan: WorkspacePlan;
  /** 按实际顺序返回创建、创建后核验及准备命令的结果和完整输出。 */
  readonly commands: readonly WorkspaceCommand[];
} & (
  | { readonly status: 'ready'; readonly workspace: WorkspaceIdentity }
  | {
      readonly status: 'failed';
      readonly stage: 'create' | 'prepare';
      readonly error: WorkspaceError;
    }
);

export interface Workspaces {
  /** 只读识别；非 Git、bare 仓库、路径或 Git 错误抛 WorkspaceError。 */
  inspect(
    directory: string,
    options?: WorkspaceExecutionOptions,
  ): Promise<WorkspaceIdentity>;
  /** 只读定位主工作树、公共排除文件及共享安装的 Git 跟踪冲突。 */
  inspectProject(
    directory: string,
    options?: WorkspaceExecutionOptions,
  ): Promise<ProjectWorkspace>;
  /** 只读规划；不创建分支、目录、工作树或执行准备。 */
  plan(options: WorkspacePlanOptions): Promise<WorkspacePlan>;
  /** 运行组织须先保存运行与占用。失败保留现场；已有工作树跳过 prepare。 */
  materialize(
    plan: WorkspacePlan,
    options?: WorkspaceExecutionOptions & {
      readonly prepare?: readonly (readonly string[])[];
    },
  ): Promise<WorkspaceMaterialization>;
}

export interface WorkspacesOptions {
  /** 生命周期由调用者管理；本 Module 不关闭执行范围或释放资源。 */
  readonly processes: Pick<ProcessScope, 'start'>;
}
