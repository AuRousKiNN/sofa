import type { WorkflowValue } from '../../workflow-contract.js';
import type { AgentTurnRecord } from './calls-types.js';
import { usage } from './usage.js';
import { object, value } from './values.js';

export interface AgentUsageSummary {
  readonly parentTokens: number;
  readonly unknownParentTurns: number;
  readonly childTokens: number;
  readonly unknownChildThreads: number;
  /** runtime 未返回价格或计费事实，不能由 token 数虚构成本。 */
  readonly cost: 'unknown';
}
/** 仅累计本 turn 已归属的用量；历史累计值只供续接，不重复相加。 */
export function summarizeAgentUsage(
  turns: readonly AgentTurnRecord[],
): AgentUsageSummary {
  let parentTokens = 0,
    unknownParentTurns = 0,
    childTokens = 0,
    unknownChildThreads = 0;
  const children = new Map<string, WorkflowValue[]>();
  for (const turn of turns) {
    if (turn.result === null) {
      unknownParentTurns++;
      continue;
    }
    const result = object(turn.result);
    const parent = usage(result.attributedUsage ?? null);
    if (parent) parentTokens += parent.totalTokens;
    else unknownParentTurns++;
    if (result.delegation === undefined) continue;
    const delegation = object(result.delegation);
    if (!Array.isArray(delegation.children))
      throw new TypeError('已保存子代理事实损坏');
    for (const child of delegation.children as readonly unknown[]) {
      const row = object(value(child));
      if (typeof row.threadId !== 'string')
        throw new TypeError('已保存子 thread 身份损坏');
      const samples = children.get(row.threadId) ?? [];
      samples.push(row.usage ?? null);
      children.set(row.threadId, samples);
    }
  }
  for (const samples of children.values()) {
    // 同子 thread 跨父 turn 的快照可能重叠；缺少逐子 turn 明细时明确未知。
    const child = samples.length === 1 ? usage(samples[0] ?? null) : null;
    if (child) childTokens += child.totalTokens;
    else unknownChildThreads++;
  }
  return {
    parentTokens,
    unknownParentTurns,
    childTokens,
    unknownChildThreads,
    cost: 'unknown',
  };
}
