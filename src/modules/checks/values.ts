import type { WorkflowValue } from '../../workflow-contract.js';
export function json(value: unknown): WorkflowValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map((item: unknown) => json(item));
  if (
    typeof value === 'object' &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  )
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, json(item)]),
    );
  throw new TypeError('检查事实必须是普通 JSON 值');
}
export function decode(value: string): WorkflowValue {
  const parsed: unknown = JSON.parse(value);
  return json(parsed);
}
export function diagnostic(
  cause: unknown,
  seen = new Set<unknown>(),
): WorkflowValue {
  if (seen.has(cause)) return { message: '循环错误引用' };
  seen.add(cause);
  if (cause instanceof Error)
    return {
      name: cause.name,
      message: cause.message,
      stack: cause.stack ?? null,
      cause: cause.cause === undefined ? null : diagnostic(cause.cause, seen),
      errors:
        cause instanceof AggregateError
          ? Array.from(cause.errors as unknown[], (error) =>
              diagnostic(error, seen),
            )
          : [],
    };
  try {
    return json(cause);
  } catch {
    return { message: String(cause) };
  }
}
export function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
