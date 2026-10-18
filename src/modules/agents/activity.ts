/** 协议观测只解释已知 item；未知或不完整通知仍由命令层保存原始日志。 */
export interface Activity {
  identity: string;
  kind: 'tool' | 'collaboration';
  visible: boolean;
  data: {
    kind: 'tool' | 'collaboration';
    phase: 'started' | 'completed';
    threadId: string | null;
    turnId: string | null;
    itemId: string | null;
    name: string;
    status: string | null;
    observedAt: string;
    startedAt: string | null;
    completedAt: string | null;
    inputSummary: string | null;
    resultSummary: string | null;
    details: unknown;
  };
}
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null;
}
const string = (value: unknown) => (typeof value === 'string' ? value : null);
function summary(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return (typeof value === 'string' ? value : JSON.stringify(value)).slice(
    0,
    500,
  );
}
const tools = new Set([
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'webSearch',
  'imageView',
  'imageGeneration',
]);
const collaborationItems = new Set(['collabAgentToolCall', 'subAgentActivity']);
/** 一次角色调用独占关联状态；turn 和 thread 身份参与匹配。 */
export function activityCollector(save: (activity: Activity) => void) {
  const starts = new Map<
    string,
    { at: string; item: Record<string, unknown> }
  >();
  const seen = new Set<string>();
  let anonymous = 0;
  return (method: unknown, value: unknown) => {
    if (method !== 'item/started' && method !== 'item/completed') return;
    const params = record(value),
      item = record(params?.item);
    const type = string(item?.type);
    if (
      !params ||
      !item ||
      !type ||
      (!tools.has(type) && !collaborationItems.has(type))
    )
      return;
    const threadId = string(params.threadId),
      turnId = string(params.turnId),
      itemId = string(item.id);
    // 身份缺失时不能证明重复；保留为独立观测，不把缺失值合并。
    const key = JSON.stringify([
      threadId,
      turnId,
      itemId,
      type,
      threadId && turnId && itemId ? null : ++anonymous,
    ]);
    const phase = method === 'item/started' ? 'started' : 'completed';
    const identity = JSON.stringify([
      key,
      phase,
      type === 'subAgentActivity' ? string(item.kind) : null,
    ]);
    if (seen.has(identity)) return;
    const at = new Date().toISOString();
    if (phase === 'started') starts.set(key, { at, item });
    const start = starts.get(key);
    const combined = { ...start?.item, ...item };
    const kind = collaborationItems.has(type) ? 'collaboration' : 'tool';
    save({
      identity,
      kind,
      visible: kind === 'collaboration' || phase === 'completed',
      data: {
        kind,
        phase,
        threadId,
        turnId,
        itemId,
        name: string(item.tool) ?? type,
        status: string(type === 'subAgentActivity' ? item.kind : item.status),
        observedAt: at,
        startedAt: start?.at ?? null,
        completedAt: phase === 'completed' ? at : null,
        inputSummary: summary(
          combined.command ??
            combined.arguments ??
            combined.prompt ??
            combined.revisedPrompt ??
            combined.query ??
            combined.changes ??
            combined.path,
        ),
        resultSummary:
          phase === 'completed'
            ? summary(
                item.error ??
                  item.failure ??
                  item.aggregatedOutput ??
                  item.result ??
                  item.contentItems ??
                  item.agentsStates ??
                  item.results,
              )
            : null,
        details: combined,
      },
    });
    seen.add(identity);
    if (phase === 'completed') starts.delete(key);
  };
}
