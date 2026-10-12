import type { WorkflowValue } from '../../workflow-contract.js';
type Decoder<T> = (input: unknown) => T;
export function text(input: unknown): string {
  if (typeof input !== 'string' || input.includes('\0'))
    throw new TypeError('交付字段必须是文本');
  return input;
}
export function nonempty(input: unknown): string {
  const result = text(input);
  if (!result.trim()) throw new TypeError('交付字段不能为空');
  return result;
}
export function boolean(input: unknown): boolean {
  if (typeof input !== 'boolean') throw new TypeError('交付字段必须是布尔值');
  return input;
}
export function number(input: unknown): number {
  if (typeof input !== 'number' || !Number.isFinite(input))
    throw new TypeError('交付字段必须是有限数值');
  return input;
}
export function integer(input: unknown): number {
  const result = number(input);
  if (!Number.isSafeInteger(result) || result < 0)
    throw new TypeError('交付字段必须是非负整数');
  return result;
}
export function oneOf<const T extends string | number>(
  ...values: readonly T[]
): Decoder<T> {
  return (input) => {
    const found = values.find((item) => item === input);
    if (found === undefined) throw new TypeError('交付枚举字段无效');
    return found;
  };
}
export function array<T>(decode: Decoder<T>): Decoder<T[]> {
  return (input) => {
    if (!Array.isArray(input)) throw new TypeError('交付字段必须是数组');
    return input.map((item: unknown) => decode(item));
  };
}
export const strings = array(nonempty);
export function nullable<T>(decode: Decoder<T>): Decoder<T | null> {
  return (input) => (input === null ? null : decode(input));
}
export function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new TypeError('交付字段必须是对象');
  return Object.fromEntries(Object.entries(input));
}
export function shape<T extends Record<string, Decoder<unknown>>>(
  fields: T,
): Decoder<{ [K in keyof T]: ReturnType<T[K]> }> {
  return (input) => {
    const row = object(input);
    for (const key of Object.keys(row))
      if (!Object.hasOwn(fields, key))
        throw new TypeError(`交付对象存在未知字段：${key}`);
    // 每个字段均按其 Decoder 校验；Object.fromEntries 无法保留映射键与返回类型的对应关系。
    return Object.fromEntries(
      Object.entries(fields).map(([key, decode]) => [key, decode(row[key])]),
    ) as { [K in keyof T]: ReturnType<T[K]> };
  };
}
export function value(input: unknown): WorkflowValue {
  if (input === null || typeof input === 'boolean') return input;
  if (typeof input === 'string') return text(input);
  if (typeof input === 'number') return number(input);
  if (Array.isArray(input)) return input.map((item: unknown) => value(item));
  return Object.fromEntries(
    Object.entries(object(input)).map(([key, item]) => [key, value(item)]),
  );
}
const envelope = {
  status: oneOf('success', 'fail'),
  summary: nonempty,
  artifacts: array(shape({ path: nonempty })),
  handoff: value,
};
export const buildOutput = shape({ ...envelope, commitMessage: text });
export const reviewOutput = shape({
  ...envelope,
  approved: boolean,
  findings: array(
    shape({ requirement: nonempty, met: boolean, evidence: nonempty }),
  ),
  blocking: array(
    shape({
      id: nonempty,
      kind: oneOf(
        'implementation',
        'test_implementation',
        'check_execution',
        'spec_conflict',
        'ticket_conflict',
        'environment',
        'manual_validation',
        'external_regression',
        'protocol_issue',
      ),
      owner: oneOf(
        'builder',
        'quality',
        'planner',
        'decomposer',
        'environment',
        'human',
        'external',
      ),
      description: nonempty,
      basis: strings,
      trigger: nonempty,
      consequence: nonempty,
      evidence: strings,
      closure: nonempty,
      handoff: nonempty,
      checks: strings,
      preconditions: text,
      steps: strings,
      passCriteria: text,
      affectedTickets: strings,
      invalidatedEvidence: strings,
    }),
  ),
  requiredVerification: array(
    shape({
      id: nonempty,
      description: nonempty,
      satisfied: boolean,
      evidence: strings,
    }),
  ),
});
export const documentOutput = shape({
  ...envelope,
  executionDraftPath: nonempty,
  overviewDraftPath: nonempty,
  documentedFiles: strings,
  commitMessage: text,
});
export const checkResult = shape({
  name: nonempty,
  area: oneOf('frontend', 'backend'),
  operation: oneOf('lint', 'typecheck', 'build'),
  argv: strings,
  cwd: nonempty,
  status: oneOf(
    'passed',
    'failed',
    'not-started',
    'timed-out',
    'cancelled',
    'unknown',
  ),
  passed: boolean,
  exitCode: nullable(number),
  signal: nullable(text),
  durationSeconds: number,
  stdoutPath: nonempty,
  stderrPath: nonempty,
  outputTail: text,
  error: nullable(text),
});
export const checkpoint = shape({
  version: oneOf(1),
  specPath: nonempty,
  prompt: nonempty,
  buildBase: nonempty,
  repairs: integer,
  verifications: integer,
  requiredChecks: strings,
  build: nullable(buildOutput),
  previousReview: nullable(reviewOutput),
  checks: array(checkResult),
});
export const changes = shape({
  baseline: nonempty,
  buildBase: nonempty,
  changedFiles: strings,
  diffPath: nonempty,
});
export const decision = shape({
  action: oneOf('approve', 'repair', 'verify', 'handoff'),
  owners: strings,
  checks: strings,
  reason: nonempty,
  receiptPath: nonempty,
});
export const documentContext = shape({
  executionId: nonempty,
  executionDraftPath: nonempty,
  overviewDraftPath: nonempty,
  documentPath: nonempty,
  specPath: nonempty,
  specText: nonempty,
  overview: nullable(text),
  history: strings,
  changes,
  checks: array(checkResult),
  review: reviewOutput,
  decision,
});
const factFields = {
  buildCallId: nullable(integer),
  reviewCallId: nullable(integer),
  checkIds: array(integer),
  documentCallId: nullable(integer),
};
const recoveryFacts = shape({
  sourceRunId: nonempty,
  mode: oneOf('resume', 'retry'),
  history: strings,
  sourceError: nullable(text),
});
export function facts(input: unknown) {
  const row = object(input);
  return shape({ ...factFields, recovery: nullable(recoveryFacts) })({
    ...row,
    recovery: row.recovery ?? null,
  });
}
export const publicationContents = shape({
  projectId: nonempty,
  workspacePath: nonempty,
  dataPath: nonempty,
  specKey: nonempty,
  revision: integer,
  observedAt: nonempty,
  context: documentContext,
  reportText: nullable(text),
  overviewText: nullable(text),
  indexBefore: nullable(text),
  indexAfter: nullable(text),
  projection: nullable(text),
  projectionIndexBefore: nullable(text),
  projectionIndex: nullable(text),
  handoffPath: nonempty,
});
export const receiptContents = shape({
  runId: nonempty,
  specPath: nonempty,
  buildBase: nonempty,
  baseline: nonempty,
  review: reviewOutput,
  decision,
  checks: array(checkResult),
  callId: integer,
  checkIds: array(integer),
});
export function json<T>(text: string, decode: Decoder<T>): T {
  const input: unknown = JSON.parse(text);
  return decode(input);
}
