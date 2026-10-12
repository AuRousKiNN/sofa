import type { WorkflowValue, AgentOutput } from '../../workflow-contract.js';

/** 外部、回调及数据库 JSON 统一收窄；不调用 toJSON 或丢弃字段。 */
export function value(input: unknown, seen = new Set<object>()): WorkflowValue {
  if (input === null || typeof input === 'string' || typeof input === 'boolean')
    return input;
  if (typeof input === 'number' && Number.isFinite(input)) return input;
  if (typeof input !== 'object' || seen.has(input))
    throw new TypeError('角色事实必须是无环 JSON');
  seen.add(input);
  try {
    if (Array.isArray(input))
      return Object.freeze(
        Array.from(input, (item: unknown) => value(item, seen)),
      );
    const prototype: unknown = Object.getPrototypeOf(input);
    if (
      (prototype !== null && prototype !== Object.prototype) ||
      Object.getOwnPropertySymbols(input).length
    )
      throw new TypeError('角色事实必须是普通 JSON 对象');
    return Object.freeze(
      Object.fromEntries(
        Object.entries(input).map(([key, item]: [string, unknown]) => [
          key,
          value(item, seen),
        ]),
      ),
    );
  } finally {
    seen.delete(input);
  }
}
export function encode(input: unknown): string {
  return JSON.stringify(value(input));
}
export function decode(json: string): WorkflowValue {
  const input: unknown = JSON.parse(json);
  return value(input);
}
/** value 已验证为普通无环 JSON 后，原地冻结，保留校验器给出的精确泛型。 */
export function freeze<T>(input: T): T {
  if (input !== null && typeof input === 'object') {
    for (const item of Object.values(input)) freeze(item);
    Object.freeze(input);
  }
  return input;
}
export function object(input: WorkflowValue): {
  readonly [key: string]: WorkflowValue;
} {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new TypeError('角色 JSON 必须是对象');
  // 校验已排除数组和非对象形状。
  return input as { readonly [key: string]: WorkflowValue };
}
export function output(input: unknown): AgentOutput {
  const row = object(value(input));
  if (
    (row.status !== 'success' && row.status !== 'fail') ||
    typeof row.summary !== 'string' ||
    !row.summary.trim() ||
    !Array.isArray(row.artifacts) ||
    row.handoff === undefined
  )
    throw new TypeError('角色输出须包含 status、summary、artifacts 和 handoff');
  const artifacts = row.artifacts.map((item: unknown) => {
    const ref = object(value(item));
    if (
      typeof ref.path !== 'string' ||
      !ref.path.trim() ||
      ref.path.includes('\0')
    )
      throw new TypeError('角色工件须包含有效路径');
    return { path: ref.path };
  });
  return {
    status: row.status,
    summary: row.summary,
    artifacts,
    handoff: row.handoff,
  };
}
export function errorValue(
  error: unknown,
  seen = new Set<unknown>(),
): WorkflowValue {
  if (seen.has(error)) return { message: '循环错误引用' };
  seen.add(error);
  if (error instanceof Error)
    return {
      name: error.name,
      message: error.message,
      stack: error.stack ?? null,
      cause: error.cause === undefined ? null : errorValue(error.cause, seen),
      errors:
        error instanceof AggregateError
          ? Array.from(error.errors as unknown[], (item) =>
              errorValue(item, seen),
            )
          : [],
    };
  try {
    return value(error);
  } catch {
    return { message: String(error) };
  }
}
