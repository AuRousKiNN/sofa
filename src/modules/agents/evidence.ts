export interface SessionEvidence {
  threads: { threadId: string; turns: unknown[] }[];
  references: { threadId: string; turnId: string; itemId: string }[];
  readableItems: number;
  gaps: string[];
}
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null;
}
const id = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** 保留原始条目；缺少身份时只报告位置，不猜测尝试归属或补造引用。 */
export function inspectTurns(
  evidence: SessionEvidence,
  threadId: string,
  turns: unknown[],
  offset: number,
) {
  for (const [index, value] of turns.entries()) {
    const turn = record(value);
    const turnId = id(turn?.id) ? turn.id : null;
    const location = `${threadId}/${turnId ?? `turn[${offset + index}]`}`;
    if (!turnId) evidence.gaps.push(`${location}：字段缺失 turn.id`);
    if (!Array.isArray(turn?.items)) {
      evidence.gaps.push(`${location}：字段缺失 turn.items，正文不可读`);
      continue;
    }
    for (const [index, value] of turn.items.entries()) {
      const item = record(value);
      const itemId = id(item?.id) ? item.id : null;
      const position = `${location}/${itemId ?? `item[${index}]`}`;
      if (!itemId) evidence.gaps.push(`${position}：字段缺失 item.id`);
      if (!id(item?.type))
        evidence.gaps.push(`${position}：字段缺失 item.type`);
      const readable =
        item?.type === 'agentMessage' || item?.type === 'userMessage'
          ? (typeof item.text === 'string' && item.text.trim().length > 0) ||
            (Array.isArray(item.content) && item.content.length > 0)
          : item !== null &&
            Object.entries(item).some(
              ([key, value]) =>
                key !== 'id' &&
                key !== 'type' &&
                value !== null &&
                value !== undefined,
            );
      if (!readable) {
        evidence.gaps.push(`${position}：字段缺失，条目正文不可读`);
        continue;
      }
      evidence.readableItems++;
      if (turnId && itemId)
        evidence.references.push({ threadId, turnId, itemId });
    }
  }
}
