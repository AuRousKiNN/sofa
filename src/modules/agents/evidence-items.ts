import { z } from 'zod';

const nonempty = z.string().trim().min(1);
const userPart = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('text'),
    text: z.string(),
    text_elements: z.array(z.unknown()).optional(),
  }),
  z
    .object({
      type: z.literal('image'),
      url: nonempty.optional(),
      fileId: nonempty.optional(),
    })
    .refine((part) => part.url || part.fileId, {
      path: ['url'],
      message: '缺少图片 url 或 fileId',
    }),
  z.object({ type: z.literal('localImage'), path: nonempty }),
  z.object({ type: z.literal('audio'), url: nonempty }),
  z.object({ type: z.literal('localAudio'), path: nonempty }),
  z.object({ type: z.literal('skill'), name: nonempty, path: nonempty }),
  z.object({ type: z.literal('mention'), name: nonempty, path: nonempty }),
]);
const outputPart = z.discriminatedUnion('type', [
  z.object({ type: z.literal('input_text'), text: z.string() }),
  z
    .object({
      type: z.literal('input_image'),
      image_url: nonempty.optional(),
      file_id: nonempty.optional(),
    })
    .refine((part) => part.image_url || part.file_id, {
      path: ['image_url'],
      message: '缺少图片 image_url 或 file_id',
    }),
  z.object({ type: z.literal('input_audio'), audio_url: nonempty }),
  z.object({
    type: z.literal('encrypted_content'),
    encrypted_content: nonempty,
  }),
]);
const commandAction = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('read'),
    command: nonempty,
    name: nonempty,
    path: nonempty,
  }),
  z.object({
    type: z.literal('listFiles'),
    command: nonempty,
    path: z.string().nullish(),
  }),
  z.object({
    type: z.literal('search'),
    command: nonempty,
    query: z.string().nullish(),
    path: z.string().nullish(),
  }),
  z.object({ type: z.literal('unknown'), command: nonempty }),
]);
const patchKind = z.discriminatedUnion('type', [
  z.object({ type: z.literal('add') }),
  z.object({ type: z.literal('delete') }),
  z.object({ type: z.literal('update'), move_path: z.string().nullish() }),
]);
const webAction = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('search'),
    query: z.string().nullish(),
    queries: z.array(z.string()).nullish(),
  }),
  z.object({ type: z.literal('openPage'), url: z.string().nullish() }),
  z.object({
    type: z.literal('findInPage'),
    url: z.string().nullish(),
    pattern: z.string().nullish(),
  }),
  z.object({ type: z.literal('other') }),
]);
const json = z
  .unknown()
  .refine((value) => value !== undefined, '必需的 JSON 字段缺失');
// 只校验协议中的必需字段及影响正文解释的字段；附加元数据不会参与可读性判断。
const schemas: Record<string, z.ZodType<Record<string, unknown>>> = {
  userMessage: z.object({ content: z.array(userPart) }),
  agentMessage: z.object({ text: z.string() }),
  plan: z.object({ text: z.string() }),
  hookPrompt: z.object({
    fragments: z.array(z.object({ text: z.string(), hookRunId: nonempty })),
  }),
  reasoning: z.object({
    summary: z.array(z.string()).default([]),
    content: z.array(z.string()).default([]),
  }),
  functionCallOutput: z.object({
    name: nonempty,
    output: z.union([z.string(), z.array(outputPart)]),
  }),
  commandExecution: z.object({
    command: nonempty,
    cwd: nonempty,
    status: nonempty,
    commandActions: z.array(commandAction),
    aggregatedOutput: z.string().nullish(),
    exitCode: z.number().int().nullish(),
  }),
  fileChange: z.object({
    changes: z.array(
      z.object({ path: nonempty, kind: patchKind, diff: z.string() }),
    ),
    status: nonempty,
  }),
  mcpToolCall: z.object({
    server: nonempty,
    tool: nonempty,
    status: nonempty,
    arguments: json,
    result: z
      .object({
        content: z.array(z.unknown()),
        structuredContent: z.unknown().optional(),
      })
      .nullish(),
    error: z.object({ message: z.string() }).nullish(),
  }),
  dynamicToolCall: z.object({
    tool: nonempty,
    arguments: json,
    status: nonempty,
    contentItems: z
      .array(
        z.discriminatedUnion('type', [
          z.object({ type: z.literal('inputText'), text: z.string() }),
          z.object({ type: z.literal('inputImage'), imageUrl: nonempty }),
          z.object({ type: z.literal('inputAudio'), audioUrl: nonempty }),
        ]),
      )
      .nullish(),
    success: z.boolean().nullish(),
  }),
  collabAgentToolCall: z.object({
    tool: nonempty,
    status: nonempty,
    senderThreadId: nonempty,
    receiverThreadIds: z.array(nonempty),
    agentsStates: z.record(
      z.string(),
      z.object({ status: nonempty, message: z.string().nullish() }),
    ),
  }),
  subAgentActivity: z.object({
    kind: nonempty,
    agentThreadId: nonempty,
    agentPath: nonempty,
  }),
  webSearch: z.object({
    query: z.string(),
    action: webAction.nullish(),
    results: z.array(z.unknown()).nullish(),
  }),
  imageView: z.object({ path: nonempty }),
  sleep: z.object({ durationMs: z.number().nonnegative() }),
  imageGeneration: z.object({
    status: nonempty,
    result: z.string(),
    revisedPrompt: z.string().nullish(),
    failure: z
      .object({
        type: z.literal('usageLimitExceeded'),
        limitId: nonempty,
        resetsAt: z.number().nullish(),
      })
      .nullish(),
  }),
  enteredReviewMode: z.object({ review: z.string() }),
  exitedReviewMode: z.object({ review: z.string() }),
  contextCompaction: z.object({}),
};
function text(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0;
}
function outputReadable(
  value: unknown,
  gap: (message: string) => void,
): boolean {
  if (typeof value === 'string') return text(value);
  if (Array.isArray(value))
    return value
      .map((part: unknown) => outputReadable(part, gap))
      .some(Boolean);
  if (!value || typeof value !== 'object') return false;
  const part = Object.fromEntries(Object.entries(value));
  switch (part.type) {
    case 'text':
    case 'input_text':
      return text(part.text);
    case 'image':
      return text(part.url) || text(part.fileId);
    case 'audio':
      return text(part.url);
    case 'localImage':
    case 'localAudio':
    case 'skill':
    case 'mention':
      return text(part.path);
    case 'input_image':
      return text(part.image_url) || text(part.file_id);
    case 'input_audio':
      return text(part.audio_url);
    case 'encrypted_content':
      gap('能力限制：加密内容的正文不可读');
      return false;
    default:
      return false;
  }
}
function fieldValue(value: unknown, path: PropertyKey[]): unknown {
  for (const segment of path) {
    if (!value || typeof value !== 'object') return undefined;
    value = Reflect.get(value, segment);
  }
  return value;
}
function webReadable(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const action = Object.fromEntries(Object.entries(value));
  switch (action.type) {
    case 'search':
      return (
        text(action.query) ||
        (Array.isArray(action.queries) && action.queries.some(text))
      );
    case 'openPage':
      return text(action.url);
    case 'findInPage':
      return text(action.url) || text(action.pattern);
    default:
      return false;
  }
}
/** webSearch.results 在协议中是开放 JSON；仅在这个明确的正文载荷内读取值。 */
function jsonReadable(value: unknown): boolean {
  if (typeof value === 'string') return text(value);
  if (typeof value === 'number' || typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.some(jsonReadable);
  if (value !== null && typeof value === 'object')
    return Object.values(value).some(jsonReadable);
  return false;
}
/** 只解释已知类型的字段；校验使用副本，报告始终保留原始条目。 */
export function readableItem(
  item: Record<string, unknown>,
  gap: (message: string) => void,
): boolean {
  const schema =
    typeof item.type === 'string' && Object.hasOwn(schemas, item.type)
      ? schemas[item.type]
      : undefined;
  if (!schema) {
    if (typeof item.type === 'string')
      gap(`能力限制：未知条目类型 ${item.type}，无法确认必需字段及正文`);
    return false;
  }
  const parsed = schema.safeParse(item);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path.join('.');
      gap(
        `字段${fieldValue(item, issue.path) === undefined ? '缺失' : '无效'} ${String(item.type)}.${field}：${issue.message}`,
      );
    }
    return false;
  }
  const value = parsed.data;
  switch (item.type) {
    case 'agentMessage':
    case 'plan':
      return text(value.text);
    case 'userMessage':
      return outputReadable(value.content, gap);
    case 'functionCallOutput':
      return outputReadable(value.output, gap);
    case 'reasoning':
      return (
        (Array.isArray(value.summary) && value.summary.some(text)) ||
        (Array.isArray(value.content) && value.content.some(text))
      );
    case 'hookPrompt':
      return (
        Array.isArray(value.fragments) &&
        value.fragments.some((fragment: unknown) => {
          return (
            fragment !== null &&
            typeof fragment === 'object' &&
            'text' in fragment &&
            text(fragment.text)
          );
        })
      );
    case 'enteredReviewMode':
    case 'exitedReviewMode':
      return text(value.review);
    case 'webSearch':
      return (
        text(value.query) ||
        webReadable(value.action) ||
        jsonReadable(value.results)
      );
    case 'imageGeneration':
      return (
        text(value.result) ||
        text(value.revisedPrompt) ||
        (value.failure !== null && value.failure !== undefined)
      );
    // 其余已知类型是工具操作或事件；只有其协议必需字段通过校验后才可引用。
    default:
      return true;
  }
}
