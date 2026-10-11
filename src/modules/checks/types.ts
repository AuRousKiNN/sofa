import type {
  QualityConfiguration,
  QualityCheckConfiguration,
  QualityCheckStatus,
  QualityResult,
  WorkflowValue,
  WorkspaceAccess,
} from '../../workflow-contract.js';
import type { ProcessScope } from '../processes/index.js';
import type { StorageDatabase, StorageExecutor } from '../storage/index.js';

interface CheckIdentity {
  readonly id: number;
  readonly runId: string;
  readonly hostProcessId: number;
  readonly name: string;
  readonly area: QualityCheckConfiguration['area'];
  readonly operation: QualityCheckConfiguration['operation'];
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly timeoutSeconds: number;
  readonly startedAt: string;
  readonly processRecordId: number | null;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdoutPath: string;
  readonly stderrPath: string;
  readonly outputTail: string;
  readonly processResult: WorkflowValue;
  readonly error: WorkflowValue;
  readonly cleanupErrors: readonly WorkflowValue[];
}
export type CheckRecord = CheckIdentity &
  (
    | {
        readonly status: 'running';
        readonly endedAt: null;
        readonly durationSeconds: null;
        readonly logsComplete: false;
      }
    | {
        readonly status: QualityCheckStatus | 'evidence-failed';
        readonly endedAt: string;
        readonly durationSeconds: number;
        readonly logsComplete: boolean;
      }
  );
export interface ChecksOptions {
  readonly database: StorageDatabase;
  readonly processes: ProcessScope;
  /** 组装入口传入 configuration 的共同校验，checks 不反向依赖配置 Module。 */
  readonly validateConfiguration: (value: unknown) => QualityConfiguration;
}
export interface CheckContext {
  readonly configuration: QualityConfiguration;
  readonly workspacePath: string;
  readonly dataPath: string;
  readonly workspaceAccess: WorkspaceAccess;
  readonly signal: AbortSignal;
  /** 短事务外呈现已保存的进展；异常沿检查调用传播。 */
  readonly onProgress?: (record: CheckRecord) => void;
  /** 在首次记录的短事务内同步关联；失败整体回滚，不启动命令。 */
  readonly onRecord: (
    record: CheckRecord,
    transaction: StorageExecutor,
  ) => void;
}
export interface Checks {
  /** 非零退出/启动失败/超时返回业务失败；证据不完整抛 CheckOperationError。
   * 本步显式选择仍须覆盖全部适用检查；取消停止剩余命令。连接和范围由调用方关闭。
   */
  run(context: CheckContext, names?: readonly string[]): Promise<QualityResult>;
}
export class CheckUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckUsageError';
  }
}
export class CheckOperationError extends Error {
  constructor(
    readonly checkId: number | null,
    readonly operation: 'record' | 'evidence',
    cause: unknown,
    readonly cleanupErrors: readonly unknown[] = [],
  ) {
    super(`检查 ${operation} 失败${checkId === null ? '' : `：${checkId}`}`, {
      cause,
    });
    this.name = 'CheckOperationError';
  }
}
