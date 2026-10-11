export type ReasoningEffort =
  'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
export type AgentRole =
  'planner' | 'decomposer' | 'builder' | 'scout' | 'reviewer' | 'documenter';
export interface SubagentConfiguration {
  readonly enabled: boolean;
  readonly max_concurrent: number;
  readonly role: string;
  readonly config_file: string;
}
export interface AgentConfiguration {
  readonly model: string;
  readonly thinking: ReasoningEffort;
  readonly subagents: SubagentConfiguration;
  /** null 为不限制业务写入；[] 为业务只读。保护路径另行约束。 */
  readonly writes: readonly string[] | null;
}
export interface QualityCheckConfiguration {
  readonly argv: readonly string[];
  readonly area: 'frontend' | 'backend';
  readonly operation: 'lint' | 'typecheck' | 'build';
  readonly timeout_seconds: number;
}
export interface EffectiveConfiguration {
  readonly defaults: AgentConfiguration & {
    readonly protected_files: readonly string[];
  };
  readonly agents: Readonly<Record<AgentRole, AgentConfiguration>>;
  readonly codex: {
    readonly fast_mode: boolean;
    readonly auth: 'cli' | 'api_key';
    readonly approval_mode: 'auto_review';
    readonly turn_timeout_s: number;
    readonly startup_timeout_s: number;
    readonly shutdown_grace_s: number;
    readonly command_network_access: false;
  };
  readonly quality: {
    readonly checks: Readonly<Record<string, QualityCheckConfiguration>>;
    readonly not_applicable: Readonly<Record<string, string>>;
  };
  readonly workspace: { readonly prepare: readonly (readonly string[])[] };
}

export type QualityConfiguration = EffectiveConfiguration['quality'];
export type QualityCheckStatus =
  'passed' | 'failed' | 'not-started' | 'timed-out' | 'cancelled' | 'unknown';
/** 纯业务结果；内部检查记录及阶段关联由宿主管理。 */
export interface QualityCheckResult {
  readonly name: string;
  readonly area: QualityCheckConfiguration['area'];
  readonly operation: QualityCheckConfiguration['operation'];
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly status: QualityCheckStatus;
  readonly passed: boolean;
  /** 实际 OS 退出码；启动失败、信号退出及未知结果不虚构退出码。 */
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly durationSeconds: number;
  readonly stdoutPath: string;
  readonly stderrPath: string;
  readonly outputTail: string;
  readonly error: string | null;
}
export interface QualityResult {
  readonly passed: boolean;
  readonly checks: readonly QualityCheckResult[];
  readonly failures: readonly string[];
  readonly artifacts: readonly string[];
}

export interface ArtifactRef {
  readonly path: string;
}

/** 宿主只解析参数；请求、规格及任务的业务组合仍由工作流校验。 */
export interface WorkflowInput {
  readonly positionals: readonly string[];
  readonly options: Readonly<Record<string, unknown>>;
}

/** 普通代码注册选项，flags 沿用 Commander 的长选项及可选短名语法。 */
export interface WorkflowOptionRegistrar {
  option(
    flags: string,
    description: string,
    parse?: (value: string) => unknown,
    defaultValue?: unknown,
  ): WorkflowOptionRegistrar;
}
export type WorkflowOptionsDeclaration = (
  options: WorkflowOptionRegistrar,
) => void | Promise<void>;

/** read 为显式业务只读；省略声明时独占，能力保护由运行宿主落实。 */
export type WorkspaceAccess = 'read' | 'write';
export type WorkspaceAccessDeclaration = (
  input: WorkflowInput,
) => WorkspaceAccess | Promise<WorkspaceAccess>;

/** 可保存的业务结果和日志；阶段返回 undefined 时保存为 null。 */
export type WorkflowValue =
  | null
  | boolean
  | number
  | string
  | readonly WorkflowValue[]
  | { readonly [key: string]: WorkflowValue };
export type WorkflowConfiguration = EffectiveConfiguration;

export interface PhaseInfo {
  readonly name: string;
  readonly kind: 'engineer' | 'agent' | 'code';
  readonly owner: string;
  readonly description: string;
  /** gate 修正预算；本步尚不提供角色调用能力。 */
  readonly retries?: number;
}
export interface PhaseContext {
  readonly signal: AbortSignal;
  /** 默认执行全部适用登记；显式选择也须包含全部必跑项，禁止自由文本命令。 */
  checks(names?: readonly string[]): Promise<QualityResult>;
  log(payload: WorkflowValue): void;
}
export interface FinishOptions {
  readonly accepted?: boolean;
  readonly reason?: string;
}
export interface RunContext {
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly startupDirectory: string;
  readonly mainWorkspacePath: string;
  readonly installationPath: string;
  readonly workspacePath: string;
  readonly dataPath: string;
  readonly workspaceAccess: WorkspaceAccess;
  readonly configuration: WorkflowConfiguration;
  log(payload: WorkflowValue): void;
  phase<T>(
    info: PhaseInfo,
    execute: (phase: PhaseContext) => Promise<T>,
  ): Promise<T>;
  /** 密封完成意图；入口返回后宿主完成统一收尾并提交终态。 */
  finish(options?: FinishOptions): Promise<0 | 1>;
}
export type Workflow = (
  context: RunContext,
  input: WorkflowInput,
) => Promise<0 | 1 | 2>;
