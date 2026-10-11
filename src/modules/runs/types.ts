import type { RunSavedContext } from './records.js';
import type {
  ResourceAccess,
  ResourceConflict,
  ResourceOccupancy,
  ResourceRequest,
} from '../coordination/index.js';
import type { ProcessClosure, ProcessRecord } from '../processes/index.js';

/** 已由运行组织核验的业务结果；这里仅负责结束事务，不签发交付验收。 */
export type RunOutcome =
  | { readonly status: 'success'; readonly reason: null }
  | { readonly status: 'fail' | 'cancelled'; readonly reason: string };

interface RunIdentity {
  readonly runId: string;
  readonly projectId: string;
  readonly workspacePath: string;
  readonly hostProcessId: number;
  readonly workflow: string;
  readonly createdAt: string;
  readonly startedAt: string;
}

export type RunRecord = RunIdentity &
  (
    | {
        readonly status: 'running';
        readonly endedAt: null;
        readonly reason: null;
      }
    | (RunOutcome & { readonly endedAt: string })
  );

export type RunEvent = {
  readonly id: number;
  readonly runId: string;
  readonly hostProcessId: number;
  readonly workflow: string;
  readonly recordedAt: string;
} & (
  | {
      readonly kind: 'started';
      readonly status: 'running';
      readonly reason: null;
    }
  | (RunOutcome & { readonly kind: 'finished' })
);

export interface StartRunOptions {
  /** 准入前登记的本次宿主；失败/拒绝后仍由创建者关闭范围。 */
  readonly host: ProcessRecord;
  readonly projectId: string;
  /** 已解析的绝对路径，允许尚未创建的新工作树。 */
  readonly workspacePath: string;
  readonly workflow: string;
  /** 上层只向允许复用的入口提供 reuse；resume/retry 使用 create 和新 ID。 */
  readonly mode: 'create' | 'reuse';
  /** 默认 write；自动申请本工作树和运行 ID，额外资源仍由业务调用方声明。 */
  readonly workspaceAccess?: ResourceAccess;
  readonly resources?: readonly ResourceRequest[];
  /** 执行入口在启动事务内固定配置和路径，低层事务调用可省略。 */
  readonly context?: RunSavedContext;
}

export type StartRunResult =
  | {
      readonly status: 'started';
      readonly run: RunRecord;
      readonly occupancies: readonly ResourceOccupancy[];
    }
  | {
      readonly status: 'conflict';
      readonly conflicts: readonly ResourceConflict[];
    }
  | {
      readonly status: 'rejected';
      readonly reason:
        | 'id-exists'
        | 'not-found'
        | 'binding-mismatch'
        | 'unfinished'
        | 'host-already-used';
    };

export interface FinishRunOptions {
  readonly host: ProcessRecord;
  /** 必要业务收尾后，在事务外等待 scope.close() 得到的原始证明。 */
  readonly closure: ProcessClosure;
  readonly outcome: RunOutcome;
}

export type FinishRunResult =
  | {
      readonly status: 'finished';
      readonly run: RunRecord;
      readonly releasedCount: number;
    }
  | { readonly status: 'already-finished'; readonly run: RunRecord }
  | {
      readonly status: 'retained';
      readonly reason: 'ownership-mismatch' | 'exit-unconfirmed';
    };
