import type {
  PhaseInfo,
  WorkflowValue,
  WorkspaceAccess,
} from '../../workflow-contract.js';

/** 本次启动事实，按真实宿主保存；同运行 ID 的前次快照继续保留。 */
export interface RunSavedContext {
  readonly recovery?: import('../../workflow-contract.js').DeliveryRecovery;
  readonly startupDirectory: string;
  readonly mainWorkspacePath: string;
  readonly installationPath: string;
  readonly workspacePath: string;
  readonly dataPath: string;
  readonly workflowPath: string;
  readonly workspaceAccess: WorkspaceAccess;
  /** 3.4 起保存；旧快照缺少该字段时保持未知。 */
  readonly cancelGraceMs?: number;
  readonly configuration: WorkflowValue;
  readonly input: WorkflowValue;
  readonly workspacePlan: WorkflowValue;
}
interface FactIdentity {
  readonly id: number;
  readonly runId: string;
  readonly hostProcessId: number;
}
export type RunPhaseRecord = FactIdentity & {
  readonly sequence: number;
  readonly info: PhaseInfo;
  readonly startedAt: string;
} & (
    | {
        readonly status: 'running';
        readonly endedAt: null;
        readonly result: null;
        readonly error: null;
      }
    | {
        readonly status: 'success';
        readonly endedAt: string;
        readonly result: WorkflowValue;
        readonly error: null;
      }
    | {
        readonly status: 'fail' | 'cancelled';
        readonly endedAt: string;
        readonly result: null;
        readonly error: WorkflowValue;
      }
  );
export interface RunLogRecord extends FactIdentity {
  readonly phaseId: number | null;
  readonly payload: WorkflowValue;
  readonly path: string;
  readonly recordedAt: string;
}
export interface RunWorkspaceCommandRecord extends FactIdentity {
  /** 实际 file/args/cwd、进程结果与独立错误；stdout/stderr 在下方文件。 */
  readonly details: WorkflowValue;
  readonly stdoutPath: string;
  readonly stderrPath: string;
  readonly recordedAt: string;
}
export interface RunDiagnostic extends FactIdentity {
  readonly phaseId: number | null;
  readonly kind: 'failure' | 'cleanup';
  readonly location: string;
  readonly error: WorkflowValue;
  readonly recordedAt: string;
}
export interface RunContextRecord {
  readonly runId: string;
  readonly hostProcessId: number;
  readonly snapshot: RunSavedContext;
  readonly recordedAt: string;
}

export interface RunCheckRecord extends FactIdentity {
  readonly phaseId: number;
  readonly checkId: number;
  readonly recordedAt: string;
  readonly check: import('../checks/index.js').CheckRecord;
}
