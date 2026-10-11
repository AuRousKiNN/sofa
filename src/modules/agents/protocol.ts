import { StringDecoder } from 'node:string_decoder';

export function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError(`${name} 必须是对象`);
  // 上述校验排除了 null 和数组；JSON 对象字段仍作为 unknown 处理。
  return value as Record<string, unknown>;
}
export function string(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim())
    throw new TypeError(`${name} 必须是非空字符串`);
  return value;
}
function id(value: unknown): value is string | number {
  return (
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isSafeInteger(value))
  );
}
export class CodexProtocolError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'CodexProtocolError';
  }
}
export type WireMessage =
  | { kind: 'response'; id: string | number; result: unknown }
  | { kind: 'error'; id: string | number; error: Record<string, unknown> }
  | {
      kind: 'notification' | 'server-request';
      method: string;
      params: unknown;
      id?: string | number;
    };
function message(value: unknown): WireMessage {
  const row = object(value, '协议消息');
  if ('method' in row) {
    const method = string(row.method, 'method');
    if ('id' in row) {
      if (!id(row.id)) throw new CodexProtocolError('无效服务端请求 ID');
      return { kind: 'server-request', method, params: row.params, id: row.id };
    }
    return { kind: 'notification', method, params: row.params };
  }
  const hasResult = 'result' in row;
  const hasError = 'error' in row;
  if (!id(row.id) || hasResult === hasError)
    throw new CodexProtocolError('响应必须有 ID 且仅包含 result 或 error');
  if ('error' in row) {
    const error = object(row.error, 'RPC error');
    if (!Number.isSafeInteger(error.code))
      throw new CodexProtocolError('RPC error 缺少整数 code');
    string(error.message, 'RPC error.message');
    return { kind: 'error', id: row.id, error };
  }
  return { kind: 'response', id: row.id, result: row.result };
}

/** 按字节解码 UTF-8，接受拆分行和 CRLF；关闭时验证最后一行，不能吞掉截断 JSON。 */
export function createProtocolReader(
  consume: (row: WireMessage) => void,
  onError: (cause: unknown) => void,
) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  function line(value: string) {
    if (!value.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
      consume(message(parsed));
    } catch (cause) {
      onError(new CodexProtocolError('Codex 协议流无效', cause));
    }
  }
  return {
    push(chunk: Buffer) {
      pending += decoder.write(chunk);
      let boundary;
      while ((boundary = pending.indexOf('\n')) >= 0) {
        const complete = pending.slice(0, boundary);
        pending = pending.slice(boundary + 1);
        line(complete);
      }
    },
    end() {
      pending += decoder.end();
      const final = pending;
      pending = '';
      line(final);
    },
  };
}

interface Pending {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (cause: unknown) => void;
}
/** 只管理关联和写入；取消、期限和进程生命周期由 Adapter 等待。 */
export function createRpc(write: (value: string) => Promise<void>) {
  let nextId = 0;
  let closed: { cause: unknown } | undefined;
  const pending = new Map<number, Pending>();
  return {
    async request(method: string, params: unknown): Promise<unknown> {
      if (closed) throw closed.cause;
      const requestId = nextId++;
      const response = new Promise<unknown>((resolve, reject) => {
        pending.set(requestId, { method, resolve, reject });
      });
      // response 在写入之前就登记且被等待；早到响应与 stdin 失败都有所属 Promise。
      const sending = write(
        JSON.stringify({ id: requestId, method, params }) + '\n',
      ).catch((cause: unknown) => {
        pending.get(requestId)?.reject(cause);
        pending.delete(requestId);
      });
      const [result] = await Promise.all([response, sending]);
      return result;
    },
    send(value: unknown) {
      if (closed)
        return Promise.reject(
          closed.cause instanceof Error
            ? closed.cause
            : new Error('协议连接已关闭', { cause: closed.cause }),
        );
      return write(JSON.stringify(value) + '\n');
    },
    observe(row: WireMessage) {
      if (row.kind !== 'response' && row.kind !== 'error') return;
      if (typeof row.id !== 'number')
        throw new CodexProtocolError(`未知请求响应 ID：${row.id}`);
      const request = pending.get(row.id);
      if (!request)
        throw new CodexProtocolError(`未知或重复响应 ID：${row.id}`);
      pending.delete(row.id);
      if (row.kind === 'error')
        request.reject(
          new CodexProtocolError(
            `${request.method} 被拒绝：${String(row.error.message)}`,
            row.error,
          ),
        );
      else request.resolve(row.result);
    },
    close(cause: unknown) {
      closed ??= { cause };
      for (const request of pending.values()) request.reject(closed.cause);
      pending.clear();
    },
  };
}
