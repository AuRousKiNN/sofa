import type { CommandResult, ProcessClosure, ProcessRecord } from './types.js';

export function scopeClosure(
  host: ProcessRecord,
  results: readonly CommandResult[],
): ProcessClosure {
  return Object.freeze({
    closed: true,
    hostProcessId: host.id,
    cleanupComplete: results.every(
      (result) => result.status !== 'unknown' && result.errors.length === 0,
    ),
    results: Object.freeze([...results]),
  });
}
