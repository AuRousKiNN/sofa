import type { CommandResult, ProcessClosure, ProcessRecord } from './types.js';

// 证明只来自本进程实际关闭并等待的执行范围；数据库标记和手工对象不能替代。
const closures = new WeakMap<ProcessClosure, ProcessRecord>();

export function scopeClosure(
  host: ProcessRecord,
  results: readonly CommandResult[],
): ProcessClosure {
  const closure: ProcessClosure = Object.freeze({
    closed: true,
    hostProcessId: host.id,
    childrenExited: results.every((result) => result.status !== 'unknown'),
    results: Object.freeze([...results]),
  });
  closures.set(closure, host);
  return closure;
}

/** 核验同一内存执行范围的关闭与实际退出证明；不核查或清理遗留现场。 */
export function confirmsScopeClosure(
  closure: ProcessClosure,
  host: ProcessRecord,
): boolean {
  const owner = closures.get(closure);
  return (
    closure.childrenExited &&
    owner !== undefined &&
    owner.id === host.id &&
    owner.runId === host.runId &&
    owner.pid === host.pid &&
    owner.startMarker === host.startMarker &&
    owner.command === host.command &&
    owner.startedAt === host.startedAt
  );
}
