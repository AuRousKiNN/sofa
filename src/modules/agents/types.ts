import type { AgentRole } from '../../workflow-contract.js';
import type { Workspaces, WorkspaceWriteScope } from '../workspaces/index.js';
import type { CommandResult, ProcessScope } from '../processes/index.js';

export type CodexTurnStatus =
  'completed' | 'failed' | 'interrupted' | 'outcome_unknown';
export type CodexJson =
  | null
  | boolean
  | number
  | string
  | readonly CodexJson[]
  | { readonly [key: string]: CodexJson };
export type CodexSandbox =
  | { readonly type: 'readOnly'; readonly networkAccess: false }
  | {
      readonly type: 'workspaceWrite';
      readonly writableRoots: readonly string[];
      readonly networkAccess: false;
      readonly excludeTmpdirEnvVar: boolean;
      readonly excludeSlashTmp: boolean;
    };
export interface CodexSubagentPolicy {
  readonly enabled: boolean;
  readonly maxConcurrent: number;
  readonly role: string;
  /** 经校验的角色快照，enabled=true 时必须指定。 */
  readonly configFile?: string;
  readonly configSha256?: string;
}
export interface CodexChildThread {
  readonly threadId: string;
  readonly parentThreadId: string;
  readonly parentTurnId: string;
  readonly declaredRole: string;
  readonly role: string | null;
  readonly requestedModel: string | null;
  readonly requestedReasoningEffort: string | null;
  readonly status:
    | 'unknown'
    | 'running'
    | 'completed'
    | 'failed'
    | 'interrupted'
    | 'shutdown'
    | 'not_found';
  readonly task: string | null;
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  readonly agentPath: string | null;
  readonly result: string | null;
  readonly error: string | null;
  readonly usage: CodexUsage | null;
  readonly cumulativeUsage: CodexUsage | null;
  readonly usageSource: 'reported' | 'unknown';
}
export interface CodexTurnOptions {
  /** 未提供时在继承的 PATH 中查找 codex；显式路径须为绝对路径。 */
  readonly executablePath?: string;
  readonly cwd: string;
  readonly model: string;
  readonly effort: string;
  readonly developerInstructions: string;
  readonly prompt: string;
  readonly outputSchema?: CodexJson;
  readonly sandbox: CodexSandbox;
  readonly fastMode: boolean;
  /** 缺省禁用，收到委派事件时仍监督违规。 */
  readonly subagents?: CodexSubagentPolicy;
  /** 仅协议续接；持久映射与兼容准入由后续角色调用层管理。 */
  readonly threadId?: string;
  /** 持久映射续接前核对实际入口和版本，拒绝在不兼容 runtime 上发 thread/resume。 */
  readonly expectedRuntime?: {
    readonly executablePath: string;
    readonly version: string;
  };
  readonly startupTimeoutMs: number;
  readonly turnTimeoutMs: number;
  /** 协议中断/关闭 stdin 后的等待上限；随后复用 processes 的 TERM→KILL。 */
  readonly shutdownGraceMs: number;
  readonly signal?: AbortSignal;
  readonly forceSignal?: AbortSignal;
  /** 同步观察；抛错归为流失败，已收集的数据仍保留。 */
  readonly onEvent?: (event: CodexEvent) => void;
}
export interface CodexEvent {
  readonly receivedAt: string;
  readonly kind: 'notification' | 'server-request';
  readonly method: string;
  readonly params: unknown;
  readonly id?: string | number;
}
export interface CodexUsage {
  readonly inputTokens: number;
  readonly cachedInputTokens: number | null;
  readonly outputTokens: number;
  readonly reasoningOutputTokens: number | null;
  readonly totalTokens: number;
}
export interface CodexTurnError {
  readonly kind:
    | 'runtime'
    | 'protocol'
    | 'process'
    | 'timeout'
    | 'interrupted'
    | 'outcome_unknown'
    | 'subagent_policy';
  readonly message: string;
  readonly cause: unknown;
}
export interface CodexTurnResult {
  readonly status: CodexTurnStatus;
  readonly error: CodexTurnError | null;
  /** 主 turn 实际观察到的终态，独立于宿主分类和 OS 退出。 */
  readonly terminalStatus: Exclude<CodexTurnStatus, 'outcome_unknown'> | null;
  readonly threadId: string | null;
  readonly turnId: string | null;
  readonly text: string;
  readonly events: readonly CodexEvent[];
  /** 完整收到的协议 stdout 与诊断 stderr；Adapter 不主动读取登录凭据。 */
  readonly stdout: string;
  readonly stderr: string;
  readonly usage: CodexUsage | null;
  readonly cumulativeUsage: CodexUsage | null;
  readonly modelContextWindow: number | null;
  readonly delegation: {
    readonly policy: CodexSubagentPolicy;
    readonly children: readonly CodexChildThread[];
    readonly violations: readonly string[];
    readonly peakConcurrent: number;
    readonly usageAttribution: 'not-applicable' | 'separate' | 'unknown';
    /** 有活跃后代时关闭所属 runtime；不把 OS 退出伪装为子 thread 的协议终态。 */
    readonly cleanupRequired: boolean;
    readonly activeAtClose: readonly string[];
    readonly runtimeClosed: boolean;
  };
  readonly runtime: {
    readonly executablePath: string | null;
    readonly version: string | null;
    readonly userAgent: string | null;
    /** thread 响应中可确认的有效字段；不宣称角色指令/权限实际执行已验证。 */
    readonly threadConfiguration: Readonly<Record<string, unknown>> | null;
  };
  readonly interruption: {
    readonly reason: 'timeout' | 'aborted';
    readonly response: 'acknowledged' | 'failed' | 'unavailable';
    readonly cause: unknown;
  } | null;
  /** 版本探测与 app-server 各自的实际退出证据；启动登记失败也保留 cleanup。 */
  readonly processes: readonly CommandResult[];
  /** 与最初错误分开保存；completed 不代表必要收尾成功。 */
  readonly cleanupErrors: readonly unknown[];
}
export interface CodexTurnDependencies {
  readonly processes: ProcessScope;
}

export interface RoleWriteProtectionOptions {
  readonly role: AgentRole;
  readonly workspacePath: string;
  readonly mainWorkspacePath: string;
  readonly runDirectory: string;
  readonly reportDirectory: string;
  readonly handoffDirectory: string;
  readonly writes: readonly string[] | null;
  readonly protectedFiles: readonly string[];
  readonly readonlyPaths?: readonly string[];
  /** 额外共享源码或宿主工件；不包含调用期间由宿主更新的数据库。 */
  readonly protectedPaths?: readonly string[];
  readonly writeScope?: WorkspaceWriteScope;
}
export interface RoleWriteProtectionDependencies {
  readonly processes: ProcessScope;
  readonly workspaces: Pick<Workspaces, 'protect'>;
  /** 先保存实际 turn，再执行权限核查；回调只能写 SQLite，不修改快照文件。 */
  readonly onTurnResult?: (result: CodexTurnResult) => void;
}
export type ProtectedRoleTurn = (
  options: CodexTurnOptions,
) => Promise<CodexTurnResult>;
export class RoleWriteProtectionError extends Error {
  constructor(
    readonly originalError: unknown,
    readonly turns: readonly CodexTurnResult[],
    readonly protectionErrors: readonly unknown[],
    readonly cleanupErrors: readonly unknown[],
  ) {
    super('角色写入保护或快照清理失败', {
      cause: originalError ?? protectionErrors[0] ?? cleanupErrors[0],
    });
    this.name = 'RoleWriteProtectionError';
  }
}
