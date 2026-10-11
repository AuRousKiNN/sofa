import type {
  WorkflowInput,
  WorkspaceAccess,
} from '../../workflow-contract.js';

export type WorkflowSource = 'global' | 'project';
export interface WorkflowDescriptor {
  readonly source: WorkflowSource;
  readonly name: string;
  readonly reference: string;
  readonly path: string;
}
export interface WorkflowDirectories {
  /** 绝对路径，由组装方提供；缺失的全局目录表示尚未安装源码。 */
  readonly globalDirectory: string;
  /** 唯一共享安装的绝对目录；未提供时 project 来源不可用。 */
  readonly projectDirectory?: string;
}
export interface WorkflowPublicOptions {
  readonly cwd?: string;
  readonly newWorktree?: boolean;
  readonly base?: string;
  readonly branch?: string;
  readonly worktreeDir?: string;
  readonly runId?: string;
  readonly help?: boolean;
  readonly cancelGraceMs?: number;
}
export interface ParsedWorkflow {
  readonly input: WorkflowInput;
  readonly publicOptions: WorkflowPublicOptions;
  /** 解析选项后计算并固定，供 runs 在准入前使用。 */
  readonly workspaceAccess: WorkspaceAccess;
}
export interface LoadedWorkflow extends WorkflowDescriptor {
  /** 只保证默认导出为函数；完整执行上下文及返回值核验由运行宿主补齐。 */
  readonly entry: (context: unknown, input: WorkflowInput) => unknown;
  /** 拒绝未知/冲突选项，返回固定的业务输入和访问方式。 */
  parse(args: readonly string[]): Promise<ParsedWorkflow>;
  /** 公共与工作流选项的帮助；不执行入口或访问声明。 */
  help(): string;
}
export interface Workflows {
  /** 只发现顶层 .ts 文件（排除 .d.ts），不执行源码。 */
  list(): Promise<readonly WorkflowDescriptor[]>;
  /** 显式来源，不切换来源，不接受任意路径。 */
  resolve(reference: string): Promise<WorkflowDescriptor>;
  /** tsx 加载不替代类型检查；一个宿主进程内不承诺重新加载源码。 */
  load(reference: string): Promise<LoadedWorkflow>;
}
export type WorkflowErrorReason =
  | 'reference'
  | 'source-unavailable'
  | 'discovery'
  | 'not-found'
  | 'load'
  | 'entry'
  | 'declaration'
  | 'options'
  | 'access';
export class WorkflowError extends Error {
  constructor(
    readonly reason: WorkflowErrorReason,
    readonly reference: string,
    readonly path: string | null,
    message: string,
    options?: ErrorOptions,
  ) {
    super(
      `工作流 ${reference || '<root>'} ${reason}：${message}${path ? `\n${path}` : ''}`,
      options,
    );
    this.name = 'WorkflowError';
  }
}
