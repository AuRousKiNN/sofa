export {
  acquireResources,
  releaseResources,
  listResourceOccupancies,
} from './coordination.js';
export type {
  ResourceAccess,
  Resource,
  ResourceRequest,
  ResourceClaim,
  ResourceOccupancy,
  ResourceConflict,
  AcquireOptions,
  AcquireResult,
  ReleaseOptions,
  ReleaseResult,
} from './types.js';
