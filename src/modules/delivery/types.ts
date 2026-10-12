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

export interface DecompositionBinding {
  readonly specPath: string;
  readonly specKey: string;
  readonly specText: string;
  readonly outputDirectory: string;
  readonly ticketSetPath: string;
  readonly originals: Readonly<Record<string, string>>;
  readonly overview: string | null;
  readonly index: string | null;
}
export interface TaskDefinition {
  readonly id: string;
  readonly path: string;
  readonly revision: number;
  readonly sha256: string;
  readonly kind: 'behavior' | 'refactor' | 'integration';
  readonly profile: 'standard' | 'critical';
  readonly blockedBy: readonly string[];
  readonly requirements: readonly string[];
}
export interface DecompositionPublication {
  readonly tasks: readonly TaskDefinition[];
  readonly id: number;
  readonly runId: string;
  readonly hostProcessId: number;
  readonly callId: number;
  readonly projectId: string;
  readonly workspacePath: string;
  readonly specPath: string;
  readonly ticketSetPath: string;
  readonly revision: number;
  readonly specRevision: number;
  readonly specSha256: string;
  readonly state: 'registered' | 'overview-written' | 'indexed';
  readonly contents: WorkflowValue;
  readonly error: string | null;
  readonly recordedAt: string;
}
