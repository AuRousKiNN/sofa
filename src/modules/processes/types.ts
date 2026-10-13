import type { StorageDatabase } from '../storage/index.js';

export interface ProcessIdentity {
  readonly pid: number;
  readonly startMarker: string;
  /** 来自 OS 的完整命令行，不能以启动参数或截断的显示文本替代。 */
  readonly command: string;
}

export type ProcessInspection =
  | { readonly status: 'alive'; readonly identity: ProcessIdentity }
  | {
      readonly status: 'exited';
      readonly evidence: 'absent' | 'reused' | 'zombie';
    }
  | { readonly status: 'unknown'; readonly cause: unknown };

export interface ProcessRecord {
  readonly id: number;
  readonly runId: string;
  readonly hostProcessId: number | null;
  readonly kind: string;
  readonly pid: number;
  readonly startMarker: string | null;
  readonly command: string;
  readonly startedAt: string;
  /** 仅表示已保存的事实；核查仍须读取 OS，宿主关闭能力也不填写此字段。 */
  readonly endedAt: string | null;
  readonly exitCode: number | null;
  readonly signal: string | null;
}

export interface ProcessScopeOptions {
  readonly database: StorageDatabase;
  readonly runId: string;
  /** TERM 到 KILL 的宽限，默认 1000ms，范围 0–60000。 */
  readonly graceMs?: number;
  /** KILL 后等待实际退出的上限，默认 1000ms，范围 1–60000。 */
  readonly killWaitMs?: number;
}

export interface CommandOptions {
  readonly file: string;
  readonly args?: readonly string[];
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly kind?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** 同步消费字节流；未提供时自动排空，避免管道阻塞。异常会触发失败收尾。 */
  readonly onStdout?: (chunk: Buffer) => void;
  readonly onStderr?: (chunk: Buffer) => void;
}

export type StopReason = 'requested' | 'timeout' | 'aborted' | 'failure';

export type CommandResult = {
  readonly pid: number | null;
  readonly recordId: number | null;
  readonly stopReason: StopReason | null;
  /** I/O、身份核查、结束记录保存及终止错误分别保留。 */
  readonly errors: readonly unknown[];
} & (
  | {
      readonly status: 'exited';
      readonly exitCode: number | null;
      readonly signal: NodeJS.Signals | null;
      /** 仅确认直接子进程退出和输出关闭，不证明所有后台后代退出。 */
      readonly evidence: 'child-exit-and-pipes-closed';
    }
  | { readonly status: 'not-started'; readonly evidence: 'spawn-failed' }
  | { readonly status: 'unknown' }
);

export interface ManagedProcess {
  readonly pid: number;
  readonly recordId: number;
  readonly identity: ProcessIdentity | null;
  write(data: string | Uint8Array): Promise<void>;
  endInput(): Promise<void>;
  /** 等待退出和输出管道关闭；非零退出码仍是正常业务返回。 */
  wait(): Promise<CommandResult>;
  terminate(options?: { readonly force?: boolean }): Promise<CommandResult>;
}

export interface ProcessClosure {
  readonly closed: true;
  readonly hostProcessId: number;
  /** 有界清理是否未留下已知未确认项；不是全部后代退出证明。 */
  readonly cleanupComplete: boolean;
  readonly results: readonly CommandResult[];
}

export interface ProcessScope {
  readonly host: ProcessRecord;
  start(options: CommandOptions): Promise<ManagedProcess>;
  /** 调用时立即禁止新启动；并发重复关闭共用结果，force 可跳过正在等待的宽限。 */
  close(options?: { readonly force?: boolean }): Promise<ProcessClosure>;
}

export class ProcessOperationError extends Error {
  constructor(
    readonly operation: 'host' | 'start' | 'identify' | 'register',
    cause: unknown,
    readonly cleanup: CommandResult | null = null,
  ) {
    super(`进程 ${operation} 失败`, { cause });
    this.name = 'ProcessOperationError';
  }
}
