import type { PhaseInfo, WorkflowValue } from '../../workflow-contract.js';

/** 持久化 JSON 只接受普通 JSON 值；不调用 toJSON，不丢弃字段或非有限数字。 */
export function value(input: unknown, seen = new Set<object>()): WorkflowValue {
  if (input === null || typeof input === 'string' || typeof input === 'boolean')
    return input;
  if (typeof input === 'number' && Number.isFinite(input)) return input;
  if (typeof input !== 'object' || seen.has(input))
    throw new TypeError('结果或日志必须是无环 JSON 值');
  seen.add(input);
  try {
    if (Array.isArray(input))
      return Object.freeze(
        Array.from(input, (item: unknown) => value(item, seen)),
      );
    const prototype: unknown = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null)
      throw new TypeError('结果或日志必须是普通 JSON 对象');
    if (Object.getOwnPropertySymbols(input).length)
      throw new TypeError('JSON 不能保存 Symbol 字段');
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
export function decode(json: string): WorkflowValue {
  const parsed: unknown = JSON.parse(json);
  return value(parsed);
}
export function encode(input: unknown): string {
  return JSON.stringify(value(input));
}
export function object(input: WorkflowValue): {
  readonly [key: string]: WorkflowValue;
} {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new TypeError('已保存 JSON 应为对象');
  // 上述校验已排除数组和其他 JSON 形状。
  return input as { readonly [key: string]: WorkflowValue };
}
export function string(input: WorkflowValue | undefined): string {
  if (typeof input !== 'string') throw new TypeError('已保存字段应为字符串');
  return input;
}
export function phaseInfo(input: unknown): PhaseInfo {
  const fields = object(value(input));
  const name = string(fields.name),
    owner = string(fields.owner),
    description = string(fields.description).replace(/\s+/g, ' ').trim();
  if (
    !name.trim() ||
    !owner.trim() ||
    !description ||
    [name, owner, description].some((text) => text.includes('\0'))
  )
    throw new TypeError('阶段名称、归属和职责说明不能为空或包含 NUL');
  if (
    description.replace(/\.+$/, '').toLowerCase() ===
    name.replaceAll('_', ' ').toLowerCase()
  )
    throw new TypeError('阶段职责说明不能只重复名称');
  const kind = fields.kind;
  if (kind !== 'engineer' && kind !== 'agent' && kind !== 'code')
    throw new TypeError('未知阶段类型');
  const retries = fields.retries ?? 0;
  if (
    typeof retries !== 'number' ||
    !Number.isSafeInteger(retries) ||
    retries < 0
  )
    throw new TypeError('阶段修正预算必须是非负整数');
  return Object.freeze({ name, owner, description, kind, retries });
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
export function errorMessage(error: unknown): string {
  const message =
    error instanceof Error ? error.message || error.name : String(error);
  return message.trim() || '运行错误未提供原因';
}
