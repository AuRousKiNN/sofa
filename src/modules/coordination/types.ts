import type { ProcessClosure, ProcessRecord } from '../processes/index.js';

export type ResourceAccess = 'read' | 'write';

/** 路径由调用者按实际归属规范化；不存在的新工作树也可以提前申请。 */
export type Resource =
  | {
      readonly kind: 'workspace' | 'document';
      readonly projectId: string;
      readonly path: string;
    }
  | { readonly kind: 'installation'; readonly projectId: string }
  | {
      readonly kind: 'acceptance-history';
      readonly projectId: string;
      readonly key: string;
    };

export interface ResourceRequest {
  readonly resource: Resource;
  readonly access: ResourceAccess;
}

export interface AcquireOptions {
  /** createProcessScope 创建的本次宿主；不使用可复用的 runId 或 PID 代替记录 ID。 */
  readonly host: ProcessRecord;
  readonly resources: readonly ResourceRequest[];
}

export interface ResourceClaim {
  readonly resourceKind: Resource['kind'] | 'run';
  /** run 资源使用空项目 ID，以保证跨项目的同运行 ID 互斥。 */
  readonly projectId: string;
  readonly resourceKey: string;
  readonly access: ResourceAccess;
}

export interface ResourceOccupancy extends ResourceClaim {
  readonly id: number;
  readonly runId: string;
  readonly hostProcessId: number;
  readonly acquiredAt: string;
}

export interface ResourceConflict {
  readonly requested: ResourceClaim;
  readonly occupancy: ResourceOccupancy;
}

export type AcquireResult =
  | {
      readonly status: 'acquired';
      readonly occupancies: readonly ResourceOccupancy[];
    }
  | {
      readonly status: 'conflict';
      readonly conflicts: readonly ResourceConflict[];
    };

export interface ReleaseOptions {
  readonly host: ProcessRecord;
  /** 在事务外等待 scope.close()；缺少真实关闭或退出证明时保留占用。 */
  readonly closure: ProcessClosure;
}

export type ReleaseResult =
  | { readonly status: 'released'; readonly count: number }
  | {
      readonly status: 'retained';
      readonly reason: 'exit-unconfirmed' | 'ownership-mismatch';
    };
