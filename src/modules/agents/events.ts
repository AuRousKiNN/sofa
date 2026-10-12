import { object, string } from './protocol.js';
import type { CodexTurnStatus, CodexUsage } from './types.js';

function count(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError(`${name} 必须是非负安全整数`);
  return value;
}
export function parseUsage(value: unknown): CodexUsage {
  const row = object(value, 'tokenUsage');
  return {
    inputTokens: count(row.inputTokens, 'inputTokens'),
    cachedInputTokens:
      row.cachedInputTokens === undefined
        ? null
        : count(row.cachedInputTokens, 'cachedInputTokens'),
    outputTokens: count(row.outputTokens, 'outputTokens'),
    reasoningOutputTokens:
      row.reasoningOutputTokens === undefined
        ? null
        : count(row.reasoningOutputTokens, 'reasoningOutputTokens'),
    totalTokens: count(row.totalTokens, 'totalTokens'),
  };
}
export function createCollector() {
  let threadId: string | null = null;
  let turnId: string | null = null;
  let terminal: Exclude<CodexTurnStatus, 'outcome_unknown'> | null = null;
  let terminalError: unknown = null;
  let lastUsage: CodexUsage | null = null;
  let totalUsage: CodexUsage | null = null;
  let modelContextWindow: number | null = null;
  const messages = new Map<string, { text: string; final: boolean }>();
  const queued: { method: string; params: unknown }[] = [];
  function item(value: unknown) {
    const row = object(value, 'item');
    if (row.type !== 'agentMessage') return;
    const itemId = string(row.id, 'item.id');
    if (typeof row.text !== 'string')
      throw new TypeError('agentMessage.text 无效');
    messages.set(itemId, {
      text: row.text,
      final: row.phase === 'final_answer',
    });
  }
  function observe(method: string, value: unknown) {
    if (!turnId) {
      queued.push({ method, params: value });
      return;
    }
    const params = object(value, `${method}.params`);
    // 子 thread、历史 turn 和未知扩展事件保留在原始记录中，不污染父 turn 的事实。
    if (params.threadId !== threadId) return;
    const eventTurnId = method.startsWith('turn/')
      ? object(params.turn, 'turn').id
      : params.turnId;
    if (eventTurnId !== turnId) return;
    if (method === 'item/agentMessage/delta') {
      const itemId = string(params.itemId, 'itemId');
      if (typeof params.delta !== 'string') throw new TypeError('delta 无效');
      const previous = messages.get(itemId);
      messages.set(itemId, {
        text: (previous?.text ?? '') + params.delta,
        final: previous?.final ?? false,
      });
    } else if (method === 'item/completed') {
      item(params.item);
    } else if (method === 'thread/tokenUsage/updated') {
      const tokens = object(params.tokenUsage, 'tokenUsage');
      if (tokens.last !== undefined && tokens.last !== null)
        lastUsage = parseUsage(tokens.last);
      if (tokens.total !== undefined && tokens.total !== null)
        totalUsage = parseUsage(tokens.total);
      if (
        tokens.modelContextWindow !== undefined &&
        tokens.modelContextWindow !== null
      )
        modelContextWindow = count(
          tokens.modelContextWindow,
          'modelContextWindow',
        );
    } else if (method === 'turn/completed') {
      const turn = object(params.turn, 'turn');
      if (Array.isArray(turn.items))
        for (const value of turn.items) item(value);
      const status = turn.status;
      if (
        status === 'completed' ||
        status === 'failed' ||
        status === 'interrupted'
      ) {
        if (terminal && terminal !== status)
          throw new Error('主 turn 收到冲突终态');
        terminal = status;
        terminalError = turn.error ?? null;
      }
    }
  }
  const relevant = new Set([
    'item/agentMessage/delta',
    'item/completed',
    'thread/tokenUsage/updated',
    'turn/completed',
    'turn/started',
  ]);
  return {
    bind(thread: string, turn: string) {
      threadId = thread;
      turnId = turn;
      for (const row of queued.splice(0)) observe(row.method, row.params);
    },
    observe(method: string, params: unknown) {
      if (relevant.has(method)) observe(method, params);
    },
    get terminal() {
      return terminal;
    },
    get error() {
      return terminalError;
    },
    snapshot() {
      const all = [...messages.values()];
      const final = all.filter((row) => row.final);
      return {
        text: (final.length ? final : all).map((row) => row.text).join('\n'),
        usage: lastUsage,
        cumulativeUsage: totalUsage,
        modelContextWindow,
      };
    },
  };
}
