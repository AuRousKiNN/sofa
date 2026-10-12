import type { PlanningTarget, WorkflowValue } from '../../workflow-contract.js';
import type { StorageDatabase } from '../storage/index.js';
export interface PlanningContext {
  readonly database: StorageDatabase;
  readonly runId: string;
  readonly hostProcessId: number;
  readonly projectId: string;
  readonly workspacePath: string;
  readonly signal: AbortSignal;
}
export interface PlanningBinding {
  readonly target: PlanningTarget;
  readonly specPath: string;
  readonly specKey: string;
  readonly original: string | null;
  readonly overview: string | null;
  readonly index: string | null;
}
export interface SpecificationPublication {
  readonly id: number;
  readonly runId: string;
  readonly hostProcessId: number;
  readonly callId: number;
  readonly projectId: string;
  readonly workspacePath: string;
  readonly specPath: string;
  readonly revision: number;
  readonly sha256: string;
  readonly plannerStatus: 'success' | 'fail';
  readonly state: 'registered' | 'overview-written' | 'indexed';
  readonly contents: WorkflowValue;
  readonly error: string | null;
  readonly recordedAt: string;
}
