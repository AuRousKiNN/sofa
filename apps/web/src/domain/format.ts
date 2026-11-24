import type { TokenUsageCounts } from '../api/schemas';

/** 缺失统计或状态的显式中文兜底，绝不伪造为 0。 */
export const EXPLICIT_UNKNOWN = '未知';

/** 将任意未知值收窄为普通键值对象（不使用不安全类型断言）。 */
export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return Object.fromEntries(Object.entries(value));
}

/** 读取有限且非负的数字，缺失或非法值返回 null。 */
export function knownNonNegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

/** 读取非空字符串，空串或非字符串返回 null。 */
export function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim().length > 0 ? value : null;
}

/** 将缺失的字符串或数值显式转换为「未知」，保留合法 0 值。 */
export function explicitUnknown(
  value: string | number | null | undefined,
): string {
  if (value === null || value === undefined) return EXPLICIT_UNKNOWN;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : EXPLICIT_UNKNOWN;
  }
  return value.length > 0 ? value : EXPLICIT_UNKNOWN;
}

/** 解析 ISO 时间戳为毫秒数；非法或空值返回 null。 */
export function parseTimestampMs(
  iso: string | null | undefined,
): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export interface ComputeElapsedMsParams {
  readonly startedAt: string | null | undefined;
  readonly endedAt?: string | null | undefined;
  readonly nowMs?: number | undefined;
}

/** 计算区间耗时（毫秒）；起止均缺失或无法确认时返回 null。 */
export function computeElapsedMs({
  startedAt,
  endedAt,
  nowMs,
}: ComputeElapsedMsParams): number | null {
  const start = parseTimestampMs(startedAt);
  if (start === null) return null;
  const end = parseTimestampMs(endedAt);
  if (end !== null) return Math.max(0, end - start);
  if (nowMs !== undefined && Number.isFinite(nowMs)) {
    return Math.max(0, nowMs - start);
  }
  return null;
}

/** 格式化毫秒耗时，缺失或负数显式返回「未知」。 */
export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return EXPLICIT_UNKNOWN;
  }
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = Math.round(seconds % 60);
  if (remSeconds === 60) {
    const adjustedMinutes = minutes + 1;
    if (adjustedMinutes < 60) return `${adjustedMinutes}m 00s`;
    const hours = Math.floor(adjustedMinutes / 60);
    return `${hours}h ${String(adjustedMinutes % 60).padStart(2, '0')}m`;
  }
  if (minutes < 60) {
    return `${minutes}m ${String(remSeconds).padStart(2, '0')}s`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
}

export interface TimestampFormatOptions {
  readonly timeZone?: string;
  readonly includeYear?: boolean;
}

function extractDateParts(
  ms: number,
  timeZone?: string,
): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
} {
  const formatOptions: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    ...(timeZone !== undefined ? { timeZone } : {}),
  };
  const formatter = new Intl.DateTimeFormat('en-CA', formatOptions);
  const parts = formatter.formatToParts(new Date(ms));
  const map = new Map<string, string>();
  for (const part of parts) {
    map.set(part.type, part.value);
  }
  return {
    year: map.get('year') ?? '0000',
    month: map.get('month') ?? '00',
    day: map.get('day') ?? '00',
    hour: map.get('hour') ?? '00',
    minute: map.get('minute') ?? '00',
    second: map.get('second') ?? '00',
  };
}

/** 格式化完整时间戳（MM-DD HH:mm:ss 或 YYYY-MM-DD HH:mm:ss），非法返回「未知」。 */
export function formatTimestamp(
  iso: string | null | undefined,
  options?: TimestampFormatOptions,
): string {
  const ms = parseTimestampMs(iso);
  if (ms === null) return EXPLICIT_UNKNOWN;
  const parts = extractDateParts(ms, options?.timeZone);
  const datePart = options?.includeYear
    ? `${parts.year}-${parts.month}-${parts.day}`
    : `${parts.month}-${parts.day}`;
  return `${datePart} ${parts.hour}:${parts.minute}:${parts.second}`;
}

/** 格式化时分秒时间（HH:mm:ss），非法返回「未知」。 */
export function formatClockTime(
  iso: string | null | undefined,
  options?: { readonly timeZone?: string },
): string {
  const ms = parseTimestampMs(iso);
  if (ms === null) return EXPLICIT_UNKNOWN;
  const parts = extractDateParts(ms, options?.timeZone);
  return `${parts.hour}:${parts.minute}:${parts.second}`;
}

/** 截断 SHA 字符串；空值返回「未知」。 */
export function shortSha(sha: string | null | undefined, length = 7): string {
  if (typeof sha !== 'string') return EXPLICIT_UNKNOWN;
  const trimmed = sha.trim();
  if (!trimmed) return EXPLICIT_UNKNOWN;
  if (length <= 0 || trimmed.length <= length) return trimmed;
  return trimmed.slice(0, length);
}

/** 紧凑展示运行或命令标识。 */
export function shortId(id: string, head = 8): string {
  if (!id) return EXPLICIT_UNKNOWN;
  if (id.length <= 16) return id;
  if (/^[0-9a-f-]{20,}$/i.test(id)) return `${id.slice(0, head)}…`;
  return id.length > 24 ? `${id.slice(0, 14)}…${id.slice(-4)}` : id;
}

/** 超长工作区路径中间截断，保留前缀与末尾真实字符（含合法末尾空格）。 */
export function truncatePathMiddle(
  path: string | null | undefined,
  maxLength = 42,
): string {
  if (typeof path !== 'string' || path.length === 0) {
    return EXPLICIT_UNKNOWN;
  }
  if (path.length <= maxLength) return path;
  if (maxLength <= 5) {
    return path.slice(0, Math.max(1, maxLength));
  }
  const available = maxLength - 1;
  const headLength = Math.max(4, Math.floor(available * 0.35));
  const tailLength = Math.max(1, available - headLength);
  return `${path.slice(0, headLength)}…${path.slice(path.length - tailLength)}`;
}

/** 从 runs.request 与 runs.specification 提取需求摘要（不与字面「未知」混淆）。 */
export function extractRequestSummary(
  request: unknown,
  specification?: string | null,
): string | null {
  if (typeof request === 'string') {
    const trimmed = request.trim();
    if (trimmed.length > 0) return trimmed;
  }

  const fields = asRecord(request);
  if (fields) {
    const issue = nonEmptyString(fields.issue)?.trim() ?? null;
    const text = nonEmptyString(fields.text)?.trim() ?? null;
    if (issue && text) return `${issue} · ${text}`;
    if (text) return text;
    if (issue) return issue;
  }

  const spec = nonEmptyString(specification)?.trim() ?? null;
  return spec;
}

/** 格式化 Token 数值；null/undefined 返回「未知」，0 保留为 "0"。 */
export function formatTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) {
    return EXPLICIT_UNKNOWN;
  }
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

export type ContextThreshold = 'normal' | 'warning' | 'danger';

export interface ContextWindowStats {
  readonly lastTokens: number | null;
  readonly contextWindow: number | null;
  readonly contextPct: number | null;
  readonly threshold: ContextThreshold | null;
}

/** 提取上下文窗口占用统计与三段阈值（<75% normal, 75-89% warning, >=90% danger）。 */
export function extractContextWindowStats(usage: unknown): ContextWindowStats {
  const obj = asRecord(usage);
  if (!obj) {
    return {
      lastTokens: null,
      contextWindow: null,
      contextPct: null,
      threshold: null,
    };
  }
  const last = asRecord(obj.last);
  const lastTokens =
    knownNonNegativeNumber(last?.totalTokens) ??
    knownNonNegativeNumber(last?.inputTokens);
  const rawWindow = knownNonNegativeNumber(obj.modelContextWindow);
  const contextWindow = rawWindow !== null && rawWindow > 0 ? rawWindow : null;
  const contextPct =
    lastTokens !== null && contextWindow !== null
      ? Math.min(100, Math.round((lastTokens / contextWindow) * 100))
      : null;
  const threshold: ContextThreshold | null =
    contextPct === null
      ? null
      : contextPct < 75
        ? 'normal'
        : contextPct < 90
          ? 'warning'
          : 'danger';
  return {
    lastTokens,
    contextWindow,
    contextPct,
    threshold,
  };
}

export interface TokenBreakdown {
  readonly input: number | null;
  readonly cachedInput: number | null;
  readonly output: number | null;
  readonly thinking: number | null;
  readonly total: number | null;
}

export interface UsageSummary {
  readonly tokens: TokenBreakdown;
  readonly stages: number;
  readonly simulated: boolean;
  readonly cacheHitPct: number | null;
  readonly context: ContextWindowStats;
}

function readTokenCounts(raw: unknown): TokenUsageCounts | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const totalTokens = knownNonNegativeNumber(obj.totalTokens);
  const inputTokens = knownNonNegativeNumber(obj.inputTokens);
  const cachedInputTokens = knownNonNegativeNumber(obj.cachedInputTokens);
  const outputTokens = knownNonNegativeNumber(obj.outputTokens);
  const reasoningOutputTokens = knownNonNegativeNumber(
    obj.reasoningOutputTokens,
  );
  if (
    totalTokens === null &&
    inputTokens === null &&
    cachedInputTokens === null &&
    outputTokens === null &&
    reasoningOutputTokens === null
  ) {
    return null;
  }
  return {
    ...(totalTokens !== null ? { totalTokens } : {}),
    ...(inputTokens !== null ? { inputTokens } : {}),
    ...(cachedInputTokens !== null ? { cachedInputTokens } : {}),
    ...(outputTokens !== null ? { outputTokens } : {}),
    ...(reasoningOutputTokens !== null ? { reasoningOutputTokens } : {}),
  };
}

/**
 * 汇总单阶段或多阶段 Token 用量：
 * - 严格不将 cachedInput / reasoningOutput 重复叠加到 input / output / total 上
 * - 不估算费用
 * - 区分 0 与缺失（缺失返回 null）
 */
export function summarizeUsage(usage: unknown): UsageSummary | null {
  if (usage === null || usage === undefined) return null;

  const rawItems: unknown[] = Array.isArray(usage)
    ? usage.map((entry) => asRecord(entry)?.usage)
    : [usage];

  let input = 0;
  let cachedInput = 0;
  let output = 0;
  let thinking = 0;
  let total = 0;

  let hasInput = false;
  let hasCached = false;
  let hasOutput = false;
  let hasThinking = false;
  let hasTotal = false;

  let stages = 0;
  let simulated = false;
  let latestContext: ContextWindowStats = {
    lastTokens: null,
    contextWindow: null,
    contextPct: null,
    threshold: null,
  };

  for (const item of rawItems) {
    const obj = asRecord(item);
    if (!obj) continue;
    if (obj.simulated === true) simulated = true;

    const ctx = extractContextWindowStats(obj);
    if (ctx.contextWindow !== null || ctx.lastTokens !== null) {
      latestContext = ctx;
    }

    const counts = readTokenCounts(obj.total);
    if (!counts) continue;
    stages += 1;

    if (counts.inputTokens !== undefined) {
      input += counts.inputTokens;
      hasInput = true;
    }
    if (counts.cachedInputTokens !== undefined) {
      cachedInput += counts.cachedInputTokens;
      hasCached = true;
    }
    if (counts.outputTokens !== undefined) {
      output += counts.outputTokens;
      hasOutput = true;
    }
    if (counts.reasoningOutputTokens !== undefined) {
      thinking += counts.reasoningOutputTokens;
      hasThinking = true;
    }

    // 仅使用报告的 totalTokens；若缺失则仅用 input + output 兜底，绝不叠加子项
    if (counts.totalTokens !== undefined) {
      total += counts.totalTokens;
      hasTotal = true;
    } else if (
      counts.inputTokens !== undefined ||
      counts.outputTokens !== undefined
    ) {
      total += (counts.inputTokens ?? 0) + (counts.outputTokens ?? 0);
      hasTotal = true;
    }
  }

  if (stages === 0) return null;

  const cacheHitPct =
    hasInput && input > 0 && hasCached
      ? Math.min(100, Math.round((cachedInput / input) * 100))
      : null;

  return {
    tokens: {
      input: hasInput ? input : null,
      cachedInput: hasCached ? cachedInput : null,
      output: hasOutput ? output : null,
      thinking: hasThinking ? thinking : null,
      total: hasTotal ? total : null,
    },
    stages,
    simulated,
    cacheHitPct,
    context: latestContext,
  };
}

export interface TokenBreakdownRow {
  readonly key: keyof TokenBreakdown;
  readonly label: string;
  readonly value: number | null;
  readonly formatted: string;
}

/** 生成 5 行 Token 明细展示行（缺失值显式标为「未知」）。 */
export function toTokenBreakdownRows(
  summary: UsageSummary | null,
): TokenBreakdownRow[] {
  const tokens = summary?.tokens ?? {
    input: null,
    cachedInput: null,
    output: null,
    thinking: null,
    total: null,
  };
  return [
    {
      key: 'input',
      label: '输入 (Input)',
      value: tokens.input,
      formatted: formatTokens(tokens.input),
    },
    {
      key: 'cachedInput',
      label: '缓存命中 (Cached input)',
      value: tokens.cachedInput,
      formatted: formatTokens(tokens.cachedInput),
    },
    {
      key: 'output',
      label: '输出 (Output)',
      value: tokens.output,
      formatted: formatTokens(tokens.output),
    },
    {
      key: 'thinking',
      label: '思考 (Thinking)',
      value: tokens.thinking,
      formatted: formatTokens(tokens.thinking),
    },
    {
      key: 'total',
      label: '总计 (Total)',
      value: tokens.total,
      formatted: formatTokens(tokens.total),
    },
  ];
}

export interface AgentExecutionMeta {
  readonly model: string | null;
  readonly provider: string | null;
  readonly reasoningEffort: string | null;
  readonly fast: boolean | null;
  readonly subagents: boolean | null;
}

/** 从角色尝试的 result 中提取实际/声明的模型、Provider 与推理强度。 */
export function extractAgentExecutionMeta(result: unknown): AgentExecutionMeta {
  const root = asRecord(result);
  const actual = asRecord(root?.actual);
  const settings = asRecord(root?.settings);

  const model =
    nonEmptyString(actual?.model) ?? nonEmptyString(settings?.model) ?? null;
  const provider =
    nonEmptyString(actual?.modelProvider) ??
    nonEmptyString(actual?.provider) ??
    nonEmptyString(settings?.provider) ??
    null;
  const reasoningEffort =
    nonEmptyString(actual?.reasoningEffort) ??
    nonEmptyString(actual?.reasoning_effort) ??
    nonEmptyString(settings?.reasoningEffort) ??
    null;

  return {
    model,
    provider,
    reasoningEffort,
    fast: typeof settings?.fast === 'boolean' ? settings.fast : null,
    subagents:
      typeof settings?.subagents === 'boolean' ? settings.subagents : null,
  };
}

/** 根据模型名或 Provider 解析内置图标路径。 */
export function modelIconPath(
  model: string | null | undefined,
  provider?: string | null,
): string | null {
  const target = `${model ?? ''} ${provider ?? ''}`.trim().toLowerCase();
  if (!target || target.startsWith('mock-')) return null;
  if (/claude|anthropic/.test(target)) return '/models/claude.png';
  if (/gemini/.test(target)) return '/models/gemini.png';
  if (/kimi|moonshot/.test(target)) return '/models/kimi.png';
  if (/glm|zai|zhipu/.test(target)) return '/models/zai.png';
  if (/gpt|\bo[134]\b|codex|openai/.test(target)) return '/models/openai.png';
  return null;
}

/** 去除外层 shell -lc 包裹，保留紧凑命令文本。 */
export function compactShellCommand(input: string | null | undefined): string {
  if (!input) return '';
  const trimmed = input.trim();
  const shellMatch =
    /^(?:\/bin\/)?(?:zsh|bash|sh)\s+-[a-z]*c\s+([\s\S]+)$/.exec(trimmed);
  if (!shellMatch?.[1]) return trimmed;
  const inner = shellMatch[1].trim();
  if (
    (inner.startsWith('"') && inner.endsWith('"')) ||
    (inner.startsWith("'") && inner.endsWith("'"))
  ) {
    return inner.slice(1, -1);
  }
  return inner;
}

/** 生成紧凑命令选择器标签。 */
export function shortCommandLabel(cmd: {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly args: unknown;
}): string {
  const rawName = cmd.name.trim();
  const baseName = rawName.includes('/')
    ? (rawName.split('/').filter(Boolean).at(-1) ?? rawName).replace(
        /\.(js|mjs|cjs)$/i,
        '',
      )
    : rawName;
  const args = Array.isArray(cmd.args)
    ? cmd.args.filter((item): item is string => typeof item === 'string')
    : [];
  let summary = baseName;
  if (args.includes('--version')) {
    summary = `${baseName} --version`;
  } else if (args.includes('app-server')) {
    summary = `${baseName} app-server`;
  } else if (args.length > 0 && rawName.includes('/')) {
    const joined = args.slice(0, 2).join(' ');
    summary = `${baseName} ${joined.length > 32 ? `${joined.slice(0, 32)}…` : joined}`;
  }
  return `${summary} · ${cmd.id.slice(0, 8)}`;
}
