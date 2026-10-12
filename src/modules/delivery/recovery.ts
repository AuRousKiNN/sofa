import type { StorageDatabase } from '../storage/index.js';
import { buildRepository } from './build-repository.js';

/** 只读检查点准入；不从运行失败或进程退出推造 stopped，不写入来源。 */
export function prepareDeliveryRecovery(
  database: StorageDatabase,
  source: {
    readonly runId: string;
    readonly hostProcessId: number;
    readonly projectId: string;
    readonly workspacePath: string;
    readonly workflow: string;
  },
) {
  if (!/^(global|project):build$/.test(source.workflow))
    throw new Error('此入口不支持规格交付恢复');
  const saved = buildRepository(database.db).checkpoint(source.runId);
  if (!saved || saved.status !== 'stopped')
    throw new Error(
      '来源必须有合法 stopped 交付检查点；running、completed 或缺少检查点均不能恢复',
    );
  const state = saved.checkpoint;
  if (
    saved.hostProcessId !== source.hostProcessId ||
    saved.projectId !== source.projectId ||
    saved.workspacePath !== source.workspacePath ||
    saved.specPath !== state.specPath ||
    !/^specs\/[A-Za-z0-9][A-Za-z0-9._-]*\/spec\.md$/.test(state.specPath) ||
    state.repairs > 3 ||
    state.verifications > 2 ||
    new Set(state.requiredChecks).size !== state.requiredChecks.length ||
    !state.requiredChecks.includes('test') ||
    new Set(state.checks.map((check) => check.name)).size !==
      state.checks.length ||
    (state.build !== null && state.build.status !== 'success') ||
    (state.previousReview !== null &&
      state.previousReview.status !== 'success') ||
    (state.build === null) !== (saved.facts.buildCallId === null) ||
    (state.previousReview === null) !== (saved.facts.reviewCallId === null) ||
    state.checks.length !== saved.facts.checkIds.length ||
    (state.build === null && state.checks.length > 0)
  )
    throw new Error('来源检查点绑定、预算或事实引用损坏');
  const history = saved.facts.recovery?.history ?? [];
  if (
    new Set(history).size !== history.length ||
    history.includes(source.runId) ||
    history.some((id) => !id.trim() || id === '.' || id === '..') ||
    (saved.facts.recovery &&
      !history.includes(saved.facts.recovery.sourceRunId))
  )
    throw new Error('来源恢复历史损坏');
  for (const id of history) {
    const ancestor = buildRepository(database.db).checkpoint(id);
    if (
      !ancestor ||
      ancestor.projectId !== source.projectId ||
      ancestor.workspacePath !== source.workspacePath ||
      ancestor.specPath !== saved.specPath
    )
      throw new Error('来源恢复历史的项目或工作树不匹配');
  }
  return saved;
}
