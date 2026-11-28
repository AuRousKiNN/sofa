import { z } from 'zod';

/** 语义化标识契约：在 L1 边界完成非空与空字符校验并打上品牌标签，避免不同 ID 混用。 */
const nonEmptyIdSchema = z
  .string()
  .refine((value) => value.trim().length > 0 && !value.includes('\0'), {
    message: '标识不能为空且不能包含空字符',
  });

export const runIdSchema = nonEmptyIdSchema.brand<'RunId'>();
export type RunId = z.infer<typeof runIdSchema>;

export const attemptIdSchema = nonEmptyIdSchema.brand<'AttemptId'>();
export type AttemptId = z.infer<typeof attemptIdSchema>;

export const stageIdSchema = nonEmptyIdSchema.brand<'StageId'>();
export type StageId = z.infer<typeof stageIdSchema>;

export const executionIdSchema = nonEmptyIdSchema.brand<'ExecutionId'>();
export type ExecutionId = z.infer<typeof executionIdSchema>;

export const commandIdSchema = nonEmptyIdSchema.brand<'CommandId'>();
export type CommandId = z.infer<typeof commandIdSchema>;

export function isRunId(value: unknown): value is RunId {
  return runIdSchema.safeParse(value).success;
}

export function parseRunId(value: unknown): RunId {
  return runIdSchema.parse(value);
}

export function isAttemptId(value: unknown): value is AttemptId {
  return attemptIdSchema.safeParse(value).success;
}

export function parseAttemptId(value: unknown): AttemptId {
  return attemptIdSchema.parse(value);
}

export function isStageId(value: unknown): value is StageId {
  return stageIdSchema.safeParse(value).success;
}

export function parseStageId(value: unknown): StageId {
  return stageIdSchema.parse(value);
}

export function isExecutionId(value: unknown): value is ExecutionId {
  return executionIdSchema.safeParse(value).success;
}

export function parseExecutionId(value: unknown): ExecutionId {
  return executionIdSchema.parse(value);
}

export function isCommandId(value: unknown): value is CommandId {
  return commandIdSchema.safeParse(value).success;
}

export function parseCommandId(value: unknown): CommandId {
  return commandIdSchema.parse(value);
}

/** 错误响应载荷。 */
export const apiErrorPayloadSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});
export type ApiErrorPayload = z.infer<typeof apiErrorPayloadSchema>;

/** 项目归属类型：显式标识或按工作区路径单列。 */
export const projectKindSchema = z.enum(['explicit', 'checkout']);
export type ProjectKind = z.infer<typeof projectKindSchema>;

export const projectIdentitySchema = z.object({
  kind: projectKindSchema,
  id: z.string(),
});
export type ProjectIdentity = z.infer<typeof projectIdentitySchema>;

export const projectCheckoutSchema = z.object({
  checkout: z.string(),
  runCount: z.number(),
});
export type ProjectCheckout = z.infer<typeof projectCheckoutSchema>;

export const projectSchema = projectIdentitySchema.extend({
  runCount: z.number(),
  checkouts: z.array(projectCheckoutSchema),
});
export type Project = z.infer<typeof projectSchema>;

export const projectsResponseSchema = z.object({
  projects: z.array(projectSchema),
});
export type ProjectsResponse = z.infer<typeof projectsResponseSchema>;

/** 运行、阶段与阶段尝试枚举。 */
export const runStatusSchema = z.enum(['running', 'completed', 'interrupted']);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const stageStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'interrupted',
]);
export type StageStatus = z.infer<typeof stageStatusSchema>;

export const acceptanceStatusSchema = z.enum(['unknown', 'passed', 'failed']);
export type AcceptanceStatus = z.infer<typeof acceptanceStatusSchema>;

export const roleSchema = z.enum([
  'planner',
  'decomposer',
  'builder',
  'reviewer',
  'scout',
  'retro',
]);
export type Role = z.infer<typeof roleSchema>;

export const reasoningEffortSchema = z.enum([
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
]);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

export const commandResultStatusSchema = z.enum([
  'exited',
  'failed',
  'cancelled',
]);
export type CommandResultStatus = z.infer<typeof commandResultStatusSchema>;

export const logStreamSchema = z.enum(['stdout', 'stderr']);
export type LogStream = z.infer<typeof logStreamSchema>;

/** 用量与多态字段契约。 */
export const tokenUsageCountsSchema = z.object({
  totalTokens: z.number().optional(),
  inputTokens: z.number().optional(),
  cachedInputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  reasoningOutputTokens: z.number().optional(),
});
export type TokenUsageCounts = z.infer<typeof tokenUsageCountsSchema>;

export const agentUsageSchema = z.looseObject({
  simulated: z.boolean().optional(),
  modelContextWindow: z.number().optional(),
  last: tokenUsageCountsSchema.optional(),
  total: tokenUsageCountsSchema.optional(),
});
export type AgentUsage = z.infer<typeof agentUsageSchema>;

export const stageUsageEntrySchema = z.object({
  round: z.number(),
  role: z.string(),
  usage: z.unknown(),
});
export type StageUsageEntry = z.infer<typeof stageUsageEntrySchema>;

export const runUsageSchema = z.union([
  z.null(),
  z.array(stageUsageEntrySchema),
  agentUsageSchema,
]);
export type RunUsage = z.infer<typeof runUsageSchema>;

export const usageByAttemptRowSchema = z.object({
  stageId: stageIdSchema,
  round: z.number(),
  attemptId: attemptIdSchema,
  executionId: executionIdSchema,
  attempt: z.number(),
  role: z.string(),
  usage: z.unknown(),
});
export type UsageByAttemptRow = z.infer<typeof usageByAttemptRowSchema>;

/** 请求与模型实际配置契约。 */
export const runRequestV2Schema = z.object({
  version: z.literal(2),
  text: z.string().nullable(),
  issue: z.string().optional(),
  reviewBase: z.string().optional(),
});
export type RunRequestV2 = z.infer<typeof runRequestV2Schema>;

export const agentSettingsSchema = z.looseObject({
  fast: z.boolean().optional(),
  subagents: z.boolean().optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  reasoningEffort: reasoningEffortSchema.optional(),
  promptFile: z.string().optional(),
  prompt: z.string().optional(),
});
export type AgentSettings = z.infer<typeof agentSettingsSchema>;

export const agentActualSchema = z.looseObject({
  model: z.unknown().optional(),
  modelProvider: z.unknown().optional(),
  provider: z.unknown().optional(),
  reasoningEffort: z.unknown().optional(),
  sandbox: z.unknown().optional(),
  approvalPolicy: z.unknown().optional(),
  approvalsReviewer: z.unknown().optional(),
  cwd: z.unknown().optional(),
  simulated: z.boolean().optional(),
});
export type AgentActual = z.infer<typeof agentActualSchema>;

export const agentProtectionViolationSchema = z.object({
  path: z.string(),
  changedPaths: z.array(z.string()),
  restored: z.boolean(),
  error: z.string().nullable(),
});

export const agentProtectionSchema = z.object({
  checked: z.boolean(),
  violations: z.array(agentProtectionViolationSchema),
});

export const agentTurnSchema = z.object({
  reply: z.string(),
  validationError: z.string().nullable(),
});

/** 各角色结构化产出。 */
export const issueReferenceSchema = z.object({
  url: z.string(),
  title: z.string(),
});
export type IssueReference = z.infer<typeof issueReferenceSchema>;

export const reviewFindingSchema = z.object({
  finding: z.string(),
  evidence: z.array(z.string()),
  blocking: z.boolean(),
});
export type ReviewFinding = z.infer<typeof reviewFindingSchema>;

export const reviewAxisSchema = z.object({
  report: z
    .string()
    .nullish()
    .transform((value) => value ?? ''),
  summary: z.string(),
  findings: z.array(reviewFindingSchema),
});
export type ReviewAxis = z.infer<typeof reviewAxisSchema>;

export const roleResultSchema = z.discriminatedUnion('role', [
  z.object({
    role: z.literal('scout'),
    summary: z.string(),
    findings: z.array(
      z.object({
        finding: z.string(),
        evidence: z.array(z.string()),
      }),
    ),
  }),
  z.object({
    role: z.literal('planner'),
    summary: z.string(),
    issue: issueReferenceSchema,
  }),
  z.object({
    role: z.literal('decomposer'),
    summary: z.string(),
    tasks: z.array(
      z.object({
        issue: issueReferenceSchema,
        parent: z.string().nullable(),
        blockedBy: z.array(z.string()),
      }),
    ),
  }),
  z.object({
    role: z.literal('builder'),
    commitMessage: z.string(),
    summary: z.string(),
    scopeExtensions: z.array(z.string()),
    remainingIssues: z.array(z.string()),
  }),
  z.object({
    role: z.literal('reviewer'),
    summary: z.string(),
    approved: z.boolean(),
    standards: reviewAxisSchema,
    spec: reviewAxisSchema,
  }),
  z.object({
    role: z.literal('retro'),
    report: z.string(),
  }),
]);
export type RoleResult = z.infer<typeof roleResultSchema>;

export const agentRecordSchema = z.looseObject({
  role: roleSchema,
  input: z.string(),
  instructions: z.string(),
  settings: agentSettingsSchema,
  executable: z.string().nullable(),
  version: z.string().nullable(),
  threadId: z.string().nullable(),
  actual: agentActualSchema.nullable(),
  turns: z.array(agentTurnSchema),
  usage: agentUsageSchema.nullable(),
  result: roleResultSchema.nullable(),
  protection: agentProtectionSchema,
  snapshot: z.string().optional(),
  error: z.string().nullable(),
  simulated: z.boolean().optional(),
  evidence: z.unknown().optional(),
});
export type AgentRecord = z.infer<typeof agentRecordSchema>;

/** 命令与程序阶段结果契约。 */
export const commandResultSchema = z.object({
  status: commandResultStatusSchema,
  pid: z.number().nullable(),
  exitCode: z.number().nullable(),
  signal: z.string().nullable(),
  error: z.string().nullable(),
  cleanupErrors: z.array(z.string()),
  outputComplete: z.boolean(),
  exitObserved: z.boolean().optional(),
});
export type CommandResult = z.infer<typeof commandResultSchema>;

export const reviewBaseResultSchema = z.object({
  sha: z.string(),
});
export type ReviewBaseResult = z.infer<typeof reviewBaseResultSchema>;

export const qualityCheckItemSchema = z.object({
  name: z.string(),
  passed: z.boolean().optional(),
  result: commandResultSchema,
  command: z
    .object({
      command: z.string(),
      args: z.array(z.string()),
      cwd: z.string(),
      env: z.record(z.string(), z.string()).optional(),
      timeoutMs: z.number().optional(),
    })
    .optional(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
});
export type QualityCheckItem = z.infer<typeof qualityCheckItemSchema>;

export const qualityStageResultSchema = z.object({
  passed: z.boolean().nullable(),
  checks: z.array(qualityCheckItemSchema),
  evidence: z.string().optional(),
  simulated: z.boolean().optional(),
});
export type QualityStageResult = z.infer<typeof qualityStageResultSchema>;

export const implementationCommitResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('unchanged'),
    files: z.array(z.string()),
    head: z.string().optional(),
  }),
  z.object({
    status: z.literal('committed'),
    files: z.array(z.string()),
    commit: z.string().nullable(),
  }),
]);
export type ImplementationCommitResult = z.infer<
  typeof implementationCommitResultSchema
>;

export const acceptanceStageResultSchema = z.object({
  acceptance: z.enum(['passed', 'failed']),
  simulated: z.boolean().optional(),
});
export type AcceptanceStageResult = z.infer<typeof acceptanceStageResultSchema>;

/** 事件行契约。 */
export const eventKindSchema = z.enum(['tool', 'collaboration']);
export type EventKind = z.infer<typeof eventKindSchema>;

export const eventPhaseSchema = z.enum(['started', 'completed']);
export type EventPhase = z.infer<typeof eventPhaseSchema>;

export const eventRowSchema = z.object({
  id: z.number(),
  runId: runIdSchema,
  stageId: stageIdSchema,
  stage: z.string(),
  round: z.number(),
  attemptId: attemptIdSchema,
  attempt: z.number(),
  executionId: executionIdSchema,
  kind: eventKindSchema,
  phase: eventPhaseSchema,
  threadId: z.string().nullable(),
  turnId: z.string().nullable(),
  itemId: z.string().nullable(),
  name: z.string().nullable(),
  status: z.string().nullable(),
  observedAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  inputSummary: z.string().nullable(),
  resultSummary: z.string().nullable(),
  details: z.unknown(),
});
export type EventRow = z.infer<typeof eventRowSchema>;

/** 命令、阶段尝试、阶段与执行契约。 */
export const commandDetailSchema = z.object({
  id: commandIdSchema,
  attemptId: attemptIdSchema.optional(),
  ordinal: z.number().optional(),
  name: z.string(),
  command: z.string(),
  args: z.unknown(),
  cwd: z.string().optional(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  result: z.unknown(),
});
export type CommandDetail = z.infer<typeof commandDetailSchema>;

export const attemptDetailSchema = z.object({
  id: attemptIdSchema,
  stageId: stageIdSchema.optional(),
  executionId: executionIdSchema,
  attempt: z.number(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  status: runStatusSchema,
  result: z.unknown(),
  error: z.string().nullable(),
  commands: z.array(commandDetailSchema),
});
export type AttemptDetail = z.infer<typeof attemptDetailSchema>;

export const stageDetailSchema = z.object({
  id: stageIdSchema,
  runId: runIdSchema.optional(),
  key: z.string(),
  round: z.number(),
  status: stageStatusSchema,
  result: z.unknown(),
  attempts: z.array(attemptDetailSchema),
});
export type StageDetail = z.infer<typeof stageDetailSchema>;

export const executionDetailSchema = z.object({
  id: executionIdSchema,
  runId: runIdSchema.optional(),
  attempt: z.number(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  config: z.unknown(),
  status: runStatusSchema,
  error: z.string().nullable(),
  cleanupErrors: z.unknown(),
});
export type ExecutionDetail = z.infer<typeof executionDetailSchema>;

const projectFieldSchema = z
  .string()
  .nullable()
  .optional()
  .transform((value) => value ?? null);

const baseRunSchema = z.object({
  id: runIdSchema,
  checkout: z.string(),
  project: projectFieldSchema,
  workflow: z.string(),
  request: z.unknown(),
  specification: z.string().nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  status: runStatusSchema,
  acceptance: acceptanceStatusSchema,
  error: z.string().nullable(),
  usage: runUsageSchema,
  usageByAttempt: z.array(usageByAttemptRowSchema),
});

export const stageProgressSchema = z.object({
  total: z.number(),
  completed: z.number(),
  running: z.number(),
  interrupted: z.number(),
  pending: z.number(),
});
export type StageProgress = z.infer<typeof stageProgressSchema>;

/** `GET /api/runs` 单条运行摘要。 */
export const runSummarySchema = baseRunSchema.extend({
  elapsedMs: z.number(),
  stageProgress: stageProgressSchema,
  recentTools: z.array(eventRowSchema),
});
export type RunSummary = z.infer<typeof runSummarySchema>;

export const runsPageResponseSchema = z.object({
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
  runs: z.array(runSummarySchema),
});
export type RunsPageResponse = z.infer<typeof runsPageResponseSchema>;

/** `GET /api/runs/:id` 运行详情。 */
export const runDetailSchema = baseRunSchema.extend({
  result: z.unknown().optional(),
  observation: z.string().optional(),
  executions: z.array(executionDetailSchema),
  stages: z.array(stageDetailSchema),
});
export type RunDetail = z.infer<typeof runDetailSchema>;

/** `GET /api/runs/:id/attempts/:attemptId` 阶段尝试详情。 */
export const attemptStageSummarySchema = stageDetailSchema.omit({
  attempts: true,
  result: true,
  runId: true,
});
export type AttemptStageSummary = z.infer<typeof attemptStageSummarySchema>;

export const attemptDetailResponseSchema = z.object({
  runId: runIdSchema,
  stage: attemptStageSummarySchema,
  attempt: attemptDetailSchema,
  execution: executionDetailSchema,
  reviewBase: z.unknown(),
});
export type AttemptDetailResponse = z.infer<typeof attemptDetailResponseSchema>;

/** `GET /api/runs/:id/events` 增量事件响应。 */
export const runEventsResponseSchema = z.object({
  events: z.array(eventRowSchema),
  nextCursor: z.number(),
  hasMore: z.boolean(),
});
export type RunEventsResponse = z.infer<typeof runEventsResponseSchema>;

/** `GET /api/runs/:id/logs` 命令列表与分块响应。 */
export const logCommandEntrySchema = z.object({
  id: commandIdSchema,
  name: z.string(),
  stdout: z.string(),
  stderr: z.string(),
});
export type LogCommandEntry = z.infer<typeof logCommandEntrySchema>;

export const logCommandsResponseSchema = z.object({
  commands: z.array(logCommandEntrySchema),
});
export type LogCommandsResponse = z.infer<typeof logCommandsResponseSchema>;

export const logChunkResponseSchema = z.object({
  command: commandIdSchema,
  stream: logStreamSchema,
  offset: z.number(),
  bytesRead: z.number(),
  nextOffset: z.number(),
  text: z.string(),
});
export type LogChunkResponse = z.infer<typeof logChunkResponseSchema>;
