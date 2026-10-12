import { object, string } from './protocol.js';
import { parseUsage } from './events.js';
import type {
  CodexChildThread,
  CodexSubagentPolicy,
  CodexUsage,
} from './types.js';

const terminal = new Set([
  'completed',
  'failed',
  'interrupted',
  'shutdown',
  'not_found',
]);
const states: Readonly<Record<string, CodexChildThread['status']>> = {
  pendingInit: 'running',
  running: 'running',
  completed: 'completed',
  errored: 'failed',
  interrupted: 'interrupted',
  shutdown: 'shutdown',
  notFound: 'not_found',
};
type MutableChild = {
  -readonly [Key in keyof CodexChildThread]: CodexChildThread[Key];
};
type Child = Omit<MutableChild, 'usage' | 'usageSource'> & {
  turns: Map<string, CodexUsage | null>;
  latestTurn: string | null;
  settledTurns: Set<string>;
  activeTurns: Set<string>;
};
function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
function sum(values: readonly CodexUsage[]): CodexUsage {
  const total = (key: keyof CodexUsage) =>
    values.some((row) => row[key] === null)
      ? null
      : values.reduce((n, row) => n + (row[key] ?? 0), 0);
  return {
    inputTokens: total('inputTokens') ?? 0,
    outputTokens: total('outputTokens') ?? 0,
    totalTokens: total('totalTokens') ?? 0,
    cachedInputTokens: total('cachedInputTokens'),
    reasoningOutputTokens: total('reasoningOutputTokens'),
  };
}

/** 只监督本 turn 可关联的后代；保留真实终态，OS 关闭证明不伪造子 thread 完成。 */
export function createDelegationTracker(policy: CodexSubagentPolicy) {
  let parent: string | null = null,
    turn: string | null = null,
    ended = false;
  const children = new Map<string, Child>();
  const active = new Set<string>();
  const violations = new Set<string>();
  const queued: { method: string; value: unknown }[] = [];
  const unlinked: { method: string; value: unknown }[] = [];
  const seen = new Set<string>();
  let peakConcurrent = 0;
  function violate(message: string) {
    violations.add(message);
  }
  function activate(child: Child) {
    if (terminal.has(child.status)) return;
    child.status = 'running';
    active.add(child.threadId);
    peakConcurrent = Math.max(peakConcurrent, active.size);
    if (!policy.enabled)
      violate(`禁用委派时创建了子 thread：${child.threadId}`);
    if (active.size > policy.maxConcurrent)
      violate(`调查委派并发 ${active.size} 超过上限 ${policy.maxConcurrent}`);
    if (ended) violate(`父 turn 结束后子 thread 仍活动：${child.threadId}`);
  }
  function child(id: string, sender: string): Child {
    if (id === parent || id === sender)
      throw new Error('调查子 thread 身份循环');
    let row = children.get(id);
    if (row) return row;
    if (sender !== parent) violate(`调查子代理递归创建后代：${sender} → ${id}`);
    row = {
      threadId: id,
      parentThreadId: sender,
      parentTurnId: turn!,
      declaredRole: policy.role,
      role: null,
      requestedModel: null,
      requestedReasoningEffort: null,
      status: 'unknown',
      task: null,
      model: null,
      reasoningEffort: null,
      agentPath: null,
      result: null,
      error: null,
      cumulativeUsage: null,
      turns: new Map(),
      latestTurn: null,
      settledTurns: new Set(),
      activeTurns: new Set(),
    };
    children.set(id, row);
    if (!policy.enabled) violate(`禁用委派时创建了子 thread：${id}`);
    if (ended) violate(`父 turn 结束后出现子 thread：${id}`);
    // 来源事实先于用量/生命周期确定时，回放已收到的子 thread 通知。
    const pending = unlinked.splice(0);
    for (const event of pending) observe(event.method, event.value);
    return row;
  }
  function state(
    row: Child,
    status: CodexChildThread['status'],
    message: string | null,
  ) {
    if (terminal.has(row.status) && !terminal.has(status)) return;
    row.status = status;
    if (terminal.has(status)) active.delete(row.threadId);
    else activate(row);
    if (status === 'completed' && message !== null) row.result = message;
    else if (terminal.has(status) && message !== null) row.error = message;
  }
  function observe(method: string, value: unknown) {
    if (
      ![
        'item/started',
        'item/completed',
        'thread/started',
        'turn/started',
        'turn/completed',
        'thread/tokenUsage/updated',
      ].includes(method)
    )
      return;
    if (!parent || !turn) {
      queued.push({ method, value });
      return;
    }
    const params = object(value, `${method}.params`);
    if (method === 'thread/started') {
      const thread = object(params.thread, 'thread');
      const sender = text(thread.parentThreadId);
      if (!sender) return;
      if (sender !== parent && !children.has(sender)) {
        unlinked.push({ method, value });
        return;
      }
      const row = child(string(thread.id, 'child thread.id'), sender);
      row.role = text(thread.agentRole) ?? row.role;
      row.model = text(thread.model) ?? row.model;
      row.reasoningEffort = text(thread.reasoningEffort) ?? row.reasoningEffort;
      if (row.role !== null && row.role !== policy.role)
        violate(
          `子 thread 使用了未授权调查角色：${row.threadId} / ${row.role}`,
        );
      activate(row);
      return;
    }
    const sender = text(params.threadId);
    if (
      sender === parent &&
      (method.startsWith('turn/')
        ? object(params.turn, 'turn').id
        : params.turnId) !== turn
    )
      return;
    if (!sender || (sender !== parent && !children.has(sender))) {
      unlinked.push({ method, value });
      return;
    }
    if (method === 'item/started' || method === 'item/completed') {
      const item = object(params.item, 'item');
      if (
        item.type !== 'collabAgentToolCall' &&
        item.type !== 'subAgentActivity'
      )
        return;
      const key = JSON.stringify([method, params]);
      if (seen.has(key)) return;
      seen.add(key);
      if (item.type === 'subAgentActivity') {
        const row = child(string(item.agentThreadId, 'agentThreadId'), sender);
        row.agentPath = text(item.agentPath) ?? row.agentPath;
        if (item.kind === 'started') activate(row);
        else if (item.kind === 'completed' || item.kind === 'interrupted')
          state(row, item.kind, null);
        return;
      }
      if (item.senderThreadId !== undefined && item.senderThreadId !== sender)
        throw new Error('协作事件 senderThreadId 与通知归属冲突');
      if (sender !== parent)
        violate(`调查子代理操作了协作工具：${sender} / ${String(item.tool)}`);
      if (item.tool === 'spawnAgent' || item.tool === 'resumeAgent') {
        if (!Array.isArray(item.receiverThreadIds))
          throw new TypeError('receiverThreadIds 无效');
        for (const id of item.receiverThreadIds) {
          const row = child(string(id, 'receiverThreadId'), sender);
          row.task = text(item.prompt) ?? row.task;
          row.requestedModel = text(item.model) ?? row.requestedModel;
          row.requestedReasoningEffort =
            text(item.reasoningEffort) ?? row.requestedReasoningEffort;
          activate(row);
        }
      }
      if (item.agentsStates !== undefined && item.agentsStates !== null)
        for (const [id, input] of Object.entries(
          object(item.agentsStates, 'agentsStates'),
        )) {
          const update = object(input, 'agentState');
          const row = children.get(id) ?? child(id, sender);
          state(
            row,
            states[String(update.status)] ?? 'unknown',
            text(update.message),
          );
        }
      return;
    }
    if (sender === parent) {
      if (method === 'turn/completed') {
        const status = object(params.turn, 'parent turn').status;
        if (
          status === 'completed' ||
          status === 'failed' ||
          status === 'interrupted'
        )
          finishParent();
      }
      return;
    }
    const row = children.get(sender)!;
    if (method === 'thread/tokenUsage/updated') {
      const id = string(params.turnId, 'child turnId');
      const tokens = object(params.tokenUsage, 'child tokenUsage');
      if (tokens.last !== undefined && tokens.last !== null)
        row.turns.set(id, parseUsage(tokens.last));
      else if (!row.turns.has(id)) row.turns.set(id, null);
      if (tokens.total !== undefined && tokens.total !== null)
        row.cumulativeUsage = parseUsage(tokens.total);
    } else {
      const current = object(params.turn, 'child turn');
      const id = string(current.id, 'child turn.id');
      if (!row.turns.has(id)) row.turns.set(id, null);
      if (method === 'turn/started') {
        if (row.latestTurn !== id && !row.settledTurns.has(id)) {
          row.latestTurn = id;
          row.activeTurns.add(id);
          row.status = 'unknown';
          activate(row);
        }
      } else {
        const previouslySettled = row.settledTurns.has(id);
        row.settledTurns.add(id);
        row.activeTurns.delete(id);
        // 旧 turn 的重复完成不能盖掉同一子 thread 上的新活跃 turn。
        if (
          row.activeTurns.size ||
          (previouslySettled && row.latestTurn !== id)
        )
          return;
        row.latestTurn = id;
        const status = current.status;
        if (
          status === 'completed' ||
          status === 'failed' ||
          status === 'interrupted'
        ) {
          const messages = Array.isArray(current.items)
            ? current.items
                .filter(
                  (item) => object(item, 'child item').type === 'agentMessage',
                )
                .map((item) => text(object(item, 'child item').text) ?? '')
                .join('\n')
            : '';
          state(
            row,
            status,
            status === 'completed'
              ? messages || null
              : current.error
                ? JSON.stringify(current.error)
                : null,
          );
        }
      }
    }
  }
  function finishParent() {
    if (ended) return;
    ended = true;
    if (active.size)
      violate(
        `父 turn 结束时仍有活跃子 thread：${[...active].sort().join(', ')}`,
      );
  }
  return {
    bind(threadId: string, turnId: string) {
      parent = threadId;
      turn = turnId;
      for (const row of queued.splice(0)) observe(row.method, row.value);
    },
    observe,
    finishParent,
    get activeThreadIds() {
      return [...active].sort();
    },
    snapshot() {
      const records: CodexChildThread[] = [...children.values()]
        .sort((a, b) => a.threadId.localeCompare(b.threadId))
        .map((row) => {
          const usages = [...row.turns.values()];
          const known =
            usages.length > 0 && usages.every((value) => value !== null);
          return {
            threadId: row.threadId,
            parentThreadId: row.parentThreadId,
            parentTurnId: row.parentTurnId,
            role: row.role,
            declaredRole: row.declaredRole,
            requestedModel: row.requestedModel,
            requestedReasoningEffort: row.requestedReasoningEffort,
            status: row.status,
            task: row.task,
            model: row.model,
            reasoningEffort: row.reasoningEffort,
            agentPath: row.agentPath,
            result: row.result,
            error: row.error,
            cumulativeUsage: row.cumulativeUsage,
            usage: known
              ? sum(
                  usages.filter((value): value is CodexUsage => value !== null),
                )
              : null,
            usageSource: known ? 'reported' : 'unknown',
          };
        });
      return {
        children: records,
        violations: [...violations],
        peakConcurrent,
        usageAttribution: !records.length
          ? ('not-applicable' as const)
          : records.every((row) => row.usage !== null)
            ? ('separate' as const)
            : ('unknown' as const),
      };
    },
  };
}
