import type {
  AgentCall,
  AgentOutput,
  AgentRole,
  EffectiveConfiguration,
  WorkflowValue,
  WorkspaceAccess,
} from '../../workflow-contract.js';
import type { ProcessScope } from '../processes/index.js';
import type { StorageDatabase, StorageExecutor } from '../storage/index.js';
import type { Workspaces } from '../workspaces/index.js';

export interface AgentCallRecord {
  readonly id: number;
  readonly runId: string;
  readonly hostProcessId: number;
  readonly projectId: string;
  readonly workspacePath: string;
  readonly role: AgentRole;
  readonly model: string;
  readonly configuration: WorkflowValue;
  readonly directory: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly status:
    'running' | 'success' | 'fail' | 'cancelled' | 'evidence-failed';
  readonly output: WorkflowValue;
  readonly error: WorkflowValue;
  readonly cleanupErrors: readonly WorkflowValue[];
  readonly evidenceComplete: boolean;
}
export interface AgentTurnRecord {
  readonly id: number;
  readonly callId: number;
  readonly sequence: number;
  readonly purpose: 'initial' | 'structure' | 'gate';
  readonly prompt: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  /** 含原始输出、事件、用量及独立进程/收尾结果，JSON 读取时仍为校验过的普通值。 */
  readonly result: WorkflowValue;
  readonly stdoutPath: string;
  readonly stderrPath: string;
  readonly outputPath: string;
  readonly logsComplete: boolean;
}
export interface AgentOutputRecord {
  readonly id: number;
  readonly callId: number;
  readonly turnId: number;
  readonly valid: boolean;
  readonly output: WorkflowValue;
  readonly error: WorkflowValue;
  readonly gates: WorkflowValue;
  readonly recordedAt: string;
}
export interface AgentThreadRecord {
  readonly id: number;
  readonly runId: string;
  readonly role: AgentRole;
  readonly projectId: string;
  readonly workspacePath: string;
  readonly compatibility: string;
  readonly callId: number;
  readonly threadId: string | null;
  readonly lastTurnId: string | null;
  readonly state: 'active' | 'idle' | 'failed';
  readonly executablePath: string | null;
  readonly runtimeVersion: string | null;
  readonly usageBaseline: WorkflowValue;
  readonly updatedAt: string;
}
export interface AgentsOptions {
  readonly database: StorageDatabase;
  readonly processes: ProcessScope;
  readonly workspaces: Pick<Workspaces, 'protect'>;
  readonly executablePath?: string;
}
export interface AgentExecutionContext {
  readonly projectId: string;
  readonly role: AgentRole;
  readonly retries: number;
  readonly workspacePath: string;
  readonly mainWorkspacePath: string;
  readonly dataPath: string;
  readonly workspaceAccess: WorkspaceAccess;
  readonly protectedPaths: readonly string[];
  readonly configuration: EffectiveConfiguration;
  readonly signal: AbortSignal;
  readonly forceSignal?: AbortSignal;
  /** 事务外呈现已保存的调用进展；抛错仍进入所属调用的失败收尾。 */
  readonly onProgress?: (record: AgentCallRecord) => void;
  /** 同步关联初始事实；失败原子回滚且不启动 runtime。 */
  readonly onRecord: (
    record: AgentCallRecord,
    transaction: StorageExecutor,
  ) => void;
}
export interface Agents {
  call<T extends AgentOutput>(
    context: AgentExecutionContext,
    options: AgentCall<T>,
  ): Promise<T>;
}
export class AgentCallError extends Error {
  constructor(
    readonly callId: number | null,
    readonly operation:
      | 'usage'
      | 'runtime'
      | 'output'
      | 'gate'
      | 'role'
      | 'protection'
      | 'evidence',
    cause: unknown,
    readonly actualOutput: WorkflowValue = null,
    readonly turns: readonly import('./types.js').CodexTurnResult[] = [],
    readonly cleanupErrors: readonly unknown[] = [],
  ) {
    super(
      `角色调用 ${operation} 失败${callId === null ? '' : `：${callId}`}：${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = 'AgentCallError';
  }
}
