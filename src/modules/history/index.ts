import { join } from 'node:path';
import { openHistoryReader, createQueries } from './queries.js';
import type { HistoryReader } from './queries.js';
import { openDatabase } from './database.js';
import { backgroundStore, canClaimBackgroundRole } from './background.js';
import { runCompletionStore } from './completion.js';
import { HistoryQueryError } from './logs.js';
export { openHistory, errorDetails } from './records.js';
export type { History } from './records.js';
export { openHistoryReader } from './queries.js';
export type { HistoryReader } from './queries.js';
export type { ProjectIdentity } from './queries.js';
export { HistoryQueryError, validateLogRange } from './logs.js';

export type { BackgroundState, BackgroundView } from './background.js';
export { canClaimBackgroundRole } from './background.js';
export {
  completionFileName,
  completionFilePrefix,
  executorLeaseName,
  executorLeasePrefix,
  executorLeaseSuffix,
  legacyCompletionFileName,
  reportFileName,
  stateFileName,
  stateLockName,
  temporaryName,
  temporarySuffix,
} from './artifacts.js';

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
  } finally {
    reader.close();
  }
  const store = backgroundStore(dataRoot, runId, role);
  return {
    ...store,
    claim(
      settings: (
        run: NonNullable<ReturnType<HistoryReader['detail']>>,
      ) => Record<string, unknown>,
    ) {
      const storage = openDatabase(join(dataRoot, 'sofa.db'));
      try {
        // 与 resume 的 BEGIN IMMEDIATE 串行：资格核对和新认领发布之间不能追加执行。
        return storage.transaction(() => {
          if (!canClaimBackgroundRole(store.view().status)) return null;
          const run = createQueries(
            { db: storage.db, read: (action) => action() },
            dataRoot,
          ).detail(runId);
          if (!run)
            throw new HistoryQueryError(
              'run_not_found',
              `运行不存在：${runId}`,
            );
          return store.claim(settings(run));
        });
      } finally {
        storage.close();
      }
    },
  };
}
