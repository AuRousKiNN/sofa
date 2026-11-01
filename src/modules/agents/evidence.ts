import { readableItem } from './evidence-items.js';

export type SessionOrigin =
  | {
      kind: 'spawnAgent';
      parentThreadId: string;
      turnId: string;
      itemId: string;
    }
  | {
      kind: 'parentThreadId';
      parentThreadId: string;
      metadata: Record<string, unknown>;
    };
export interface SessionEvidence {
  threads: { threadId: string; turns: unknown[]; origins: SessionOrigin[] }[];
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
  spawned: (threadId: string, origin: SessionOrigin) => void,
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
      const readable = item
        ? readableItem(item, (message) =>
            evidence.gaps.push(`${position}：${message}`),
          )
        : false;
      if (!readable) {
        evidence.gaps.push(`${position}：条目正文不可读`);
        continue;
      }
      evidence.readableItems++;
      if (turnId && itemId) {
        evidence.references.push({ threadId, turnId, itemId });
        if (
          item?.type === 'collabAgentToolCall' &&
          item.tool === 'spawnAgent' &&
          item.status === 'completed' &&
          item.senderThreadId === threadId &&
          Array.isArray(item.receiverThreadIds)
        )
          for (const child of item.receiverThreadIds)
            if (id(child))
              spawned(child, {
                kind: 'spawnAgent',
                parentThreadId: threadId,
                turnId,
                itemId,
              });
      }
    }
  }
}
