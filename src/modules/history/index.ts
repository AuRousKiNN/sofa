import { join } from 'node:path';
import { openHistoryReader } from './queries.js';
import { backgroundStore } from './background.js';
import { runCompletionStore } from './completion.js';
import { HistoryQueryError } from './logs.js';
export { openHistory, errorDetails } from './records.js';
export type { History } from './records.js';
export { openHistoryReader } from './queries.js';
export type { HistoryReader } from './queries.js';
export { HistoryQueryError, validateLogRange } from './logs.js';

export type { BackgroundState, BackgroundView } from './background.js';

/** 收尾事实独立于已关闭的写连接，不改变 SQLite schema。 */
export function openRunCompletionStore(dataRoot: string, runId: string) {
  const reader = openHistoryReader(join(dataRoot, 'sofa.db'));
  try {
    if (!reader.detail(runId))
      throw new HistoryQueryError('run_not_found', `运行不存在：${runId}`);
  } finally {
    reader.close();
  }
  return runCompletionStore(dataRoot, runId);
}

/** 文件工件写入口同样先核对运行身份；不修改 SQLite schema。 */
export function openBackgroundStore(
  dataRoot: string,
  runId: string,
  role: string,
) {
  const reader = openHistoryReader(join(dataRoot, 'sofa.db'));
  try {
    if (!reader.detail(runId))
      throw new HistoryQueryError('run_not_found', `运行不存在：${runId}`);
    return backgroundStore(dataRoot, runId, role);
  } finally {
    reader.close();
  }
}
