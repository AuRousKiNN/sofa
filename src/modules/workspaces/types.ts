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
    readonly operation:
      | 'inspect'
      | 'plan'
      | 'create'
      | 'prepare'
      | 'protect'
      | 'changes'
      | 'commit',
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

export interface WorkspaceWriteScope {
  readonly path: string;
  readonly kind: 'file' | 'directory';
}
export interface WorkspaceProtectionOptions {
  readonly workspacePath: string;
  /** 工作区相对路径/glob；null 表示业务写入不受白名单限制。 */
  readonly writes: readonly string[] | null;
  readonly protectedFiles: readonly string[];
  /** 宿主维护的业务路径模式，优先于白名单和绑定 scope。 */
  readonly readonlyPatterns?: readonly string[];
  /** 绝对路径；目录包含全部后代，优先于写入例外和绑定范围。 */
  readonly readonlyPaths?: readonly string[];
  readonly protectedPaths?: readonly string[];
  /** 仅当前调用的报告与交接目录；不授予整个运行资料目录权限。 */
  readonly writablePaths?: readonly string[];
  readonly writeScope?: WorkspaceWriteScope;
}
export interface WorkspaceRestoration {
  readonly path: string;
  readonly reason: string;
  readonly status: 'restored' | 'removed' | 'conflict' | 'failed';
  readonly cause: unknown;
}
export class WorkspacePermissionError extends Error {
  constructor(
    readonly changedPaths: readonly string[],
    readonly breaches: readonly WorkspaceRestoration[],
  ) {
    super(
      `角色越界修改：${breaches.map((item) => `${item.path}（${item.reason}，${item.status}）`).join('、')}`,
    );
    this.name = 'WorkspacePermissionError';
  }
}
export interface WorkspaceProtection {
  /** 相对调用前状态检查并恢复越界；任何一次越界后持续失败。 */
  check(): Promise<readonly string[]>;
  /** 调用者须等待所有 turn 与最终 check，再销毁调用外备份。 */
  close(): Promise<void>;
}

export interface WorkspaceChanges {
  readonly baseline: string;
  readonly base: string;
  readonly changedFiles: readonly string[];
  readonly diff: string;
}
export interface Workspaces {
  /** 从实际 HEAD/工作树取差异，包含 Git 可见未跟踪文件。 */
  changes(
    workspacePath: string,
    base?: string,
    options?: WorkspaceExecutionOptions,
  ): Promise<WorkspaceChanges>;
  /** 只提交指定的实际改动路径；无改动返回当前 HEAD，保留其他暂存内容。 */
  commit(
    workspacePath: string,
    message: string,
    paths: readonly string[],
    options?: WorkspaceExecutionOptions,
  ): Promise<string>;

  /** 快照真实文件与 index；失败清理部分备份，调用者管理成功快照生命周期。 */
  protect(options: WorkspaceProtectionOptions): Promise<WorkspaceProtection>;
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
