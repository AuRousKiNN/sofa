import { agentRecordSchema } from '../../api';
import type { AgentRecord, AttemptDetailResponse } from '../../api';

/** 解析角色尝试的 AgentRecord；非角色或尚未生成完整结构时返回 null。 */
export function tryParseAgentRecord(result: unknown): AgentRecord | null {
  const parsed = agentRecordSchema.safeParse(result);
  return parsed.success ? parsed.data : null;
}

/** 若入口已解析过 AgentRecord 则直接复用，否则解析一次。 */
export function resolveAgentRecord(
  detail: AttemptDetailResponse,
  agentRecord?: AgentRecord | null,
): AgentRecord | null {
  return agentRecord !== undefined
    ? agentRecord
    : tryParseAgentRecord(detail.attempt.result);
}
