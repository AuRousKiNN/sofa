export { createProcessScope } from './scope.js';
export { inspectProcess } from './system.js';
export { confirmsScopeClosure } from './closure.js';
export { listProcessRecords, getHostProcessRecord } from './repository.js';
export { ProcessOperationError } from './types.js';
export type {
  ProcessIdentity,
  ProcessInspection,
  ProcessRecord,
  ProcessScopeOptions,
  CommandOptions,
  StopReason,
  CommandResult,
  ManagedProcess,
  ProcessClosure,
  ProcessScope,
} from './types.js';
