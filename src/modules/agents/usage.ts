import type { CodexUsage, CodexTurnResult } from './types.js';
import type { WorkflowValue } from '../../workflow-contract.js';
import { object } from './values.js';

function count(input: WorkflowValue | undefined): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 0)
    throw new TypeError('已保存 thread 用量损坏');
  return input;
}
function optional(input: WorkflowValue | undefined) {
  return input === null ? null : count(input);
}
export function usage(input: WorkflowValue): CodexUsage | null {
  if (input === null) return null;
  const row = object(input);
  return {
    inputTokens: count(row.inputTokens),
    cachedInputTokens: optional(row.cachedInputTokens),
    outputTokens: count(row.outputTokens),
    reasoningOutputTokens: optional(row.reasoningOutputTokens),
    totalTokens: count(row.totalTokens),
  };
}
/** 优先本 turn 的 last；缺失时仅用同 thread 的已知相邻累计基线，不把未知算成零。 */
export function attribution(
  result: CodexTurnResult,
  baseline: CodexUsage | null,
) {
  if (result.usage) return { usage: result.usage, source: 'reported' };
  const total = result.cumulativeUsage;
  if (!baseline || !total) return { usage: null, source: 'unknown' };
  const delta = {
    inputTokens: total.inputTokens - baseline.inputTokens,
    cachedInputTokens:
      total.cachedInputTokens === null || baseline.cachedInputTokens === null
        ? null
        : total.cachedInputTokens - baseline.cachedInputTokens,
    outputTokens: total.outputTokens - baseline.outputTokens,
    reasoningOutputTokens:
      total.reasoningOutputTokens === null ||
      baseline.reasoningOutputTokens === null
        ? null
        : total.reasoningOutputTokens - baseline.reasoningOutputTokens,
    totalTokens: total.totalTokens - baseline.totalTokens,
  };
  if (Object.values(delta).some((item) => item !== null && item < 0))
    return { usage: null, source: 'unknown' };
  return { usage: delta, source: 'cumulative-delta' };
}
