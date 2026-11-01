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
      if (item?.type === 'reasoning') {
        // 协议允许省略 summary/content 并默认为空数组；空值不是正文或字段缺失。
        const fields = ['summary', 'content'] as const;
        for (const field of fields) {
          const value = item[field];
          if (
            value !== undefined &&
            (!Array.isArray(value) ||
              !value.every((part: unknown) => typeof part === 'string'))
          )
            evidence.gaps.push(
              `${position}：字段无效 reasoning.${field}，应为字符串数组`,
            );
        }
        if (
          !fields.some((field) => {
            const value = item[field];
            return (
              Array.isArray(value) && value.some((part: unknown) => id(part))
            );
          })
        ) {
          evidence.gaps.push(
            `${position}：条目正文不可读，reasoning 无可读 summary 或 content`,
          );
          continue;
        }
      }
      const readable =
        // contextCompaction 是只含 ID 的合法事件，本身即可作为可核对依据。
        item?.type === 'reasoning' || item?.type === 'contextCompaction'
          ? true
          : item?.type === 'agentMessage' || item?.type === 'userMessage'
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
