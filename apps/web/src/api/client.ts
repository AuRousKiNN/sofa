import { z } from 'zod';
import { apiErrorPayloadSchema } from './schemas';

export type ApiErrorKind =
  'bad_request' | 'not_found' | 'unavailable' | 'http' | 'network' | 'schema';

export interface ApiErrorOptions {
  kind: ApiErrorKind;
  status: number | null;
  code: string;
  message: string;
  cause?: unknown;
}

/** 分级只读 API 错误，供上层区分 400 / 404 / 503 / 网络 / Schema 异常。 */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  readonly code: string;

  constructor(options: ApiErrorOptions) {
    super(options.message, { cause: options.cause });
    this.name = 'ApiError';
    this.kind = options.kind;
    this.status = options.status;
    this.code = options.code;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** 统一格式化 API / 未知异常消息，非空消息优先，否则回退至调用方指定文案。 */
export function formatApiErrorMessage(
  error: unknown,
  fallback = '请求失败',
): string {
  if (isApiError(error) && error.message.trim().length > 0) {
    return error.message;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  return error instanceof Error && error.name === 'AbortError';
}

function toAbortError(reason: unknown): Error {
  if (isAbortError(reason) && reason instanceof Error) return reason;
  if (typeof DOMException !== 'undefined') {
    return new DOMException('请求已取消', 'AbortError');
  }
  const error = new Error('请求已取消');
  error.name = 'AbortError';
  return error;
}

function gradeHttpStatus(status: number): ApiErrorKind {
  if (status === 400) return 'bad_request';
  if (status === 404) return 'not_found';
  if (status === 503) return 'unavailable';
  return 'http';
}

function tryParseJson(
  text: string,
): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** 统一只读 GET 请求包装：禁缓存、组合超时与 AbortSignal、按状态与契约分级报错。 */
export async function requestJson<T>(
  path: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  timeoutMs = 15_000,
): Promise<T> {
  if (signal.aborted) {
    throw toAbortError(signal.reason);
  }

  const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'GET',
      cache: 'no-store',
      signal: combined,
    });
  } catch (cause) {
    if (signal.aborted || isAbortError(cause)) {
      throw toAbortError(signal.aborted ? signal.reason : cause);
    }
    throw new ApiError({
      kind: 'network',
      status: null,
      code: 'network_error',
      message: cause instanceof Error ? cause.message : '网络请求失败',
      cause,
    });
  }

  let rawText: string;
  try {
    rawText = await response.text();
  } catch (cause) {
    if (signal.aborted || isAbortError(cause)) {
      throw toAbortError(signal.aborted ? signal.reason : cause);
    }
    throw new ApiError({
      kind: 'network',
      status: response.status,
      code: 'network_error',
      message: cause instanceof Error ? cause.message : '读取响应失败',
      cause,
    });
  }

  const parsedJson = tryParseJson(rawText);

  if (!response.ok) {
    const payload = parsedJson.ok
      ? apiErrorPayloadSchema.safeParse(parsedJson.value)
      : null;
    const code = payload?.success
      ? payload.data.error.code
      : `http_${response.status}`;
    const message = payload?.success
      ? payload.data.error.message
      : `HTTP ${response.status}`;
    throw new ApiError({
      kind: gradeHttpStatus(response.status),
      status: response.status,
      code,
      message,
    });
  }

  if (!parsedJson.ok) {
    throw new ApiError({
      kind: 'schema',
      status: response.status,
      code: 'invalid_json',
      message: '响应不是有效的 JSON',
    });
  }

  const result = schema.safeParse(parsedJson.value);
  if (!result.success) {
    throw new ApiError({
      kind: 'schema',
      status: response.status,
      code: 'schema_mismatch',
      message: `接口契约校验失败：${z.prettifyError(result.error)}`,
      cause: result.error,
    });
  }

  return result.data;
}
