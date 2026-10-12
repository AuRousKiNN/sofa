import type {
  AgentOutput,
  WorkflowValue,
  DeliveryReviewOutput,
  DeliveryDocumentOutput,
} from 'sofa';

export interface PlanOutput extends AgentOutput {
  readonly specPath: string;
  readonly commitMessage: string;
}
export interface ScoutOutput extends AgentOutput {
  readonly findings: readonly {
    readonly file: string;
    readonly note: string;
  }[];
}
export interface BuildOutput extends AgentOutput {
  readonly commitMessage: string;
}
export type ReviewOutput = DeliveryReviewOutput;
export type DocumentOutput = DeliveryDocumentOutput;
export interface DecomposeOutput extends AgentOutput {
  readonly outcome:
    'ready' | 'needs_spec_revision' | 'needs_decision' | 'artifact_error';
  readonly ticketSetPath: string;
  readonly commitMessage: string;
}

type RoleOutputs = {
  planner: PlanOutput;
  scout: ScoutOutput;
  builder: BuildOutput;
  reviewer: ReviewOutput;
  decomposer: DecomposeOutput;
  documenter: DocumentOutput;
};

type Schema = {
  readonly type: 'string' | 'boolean' | 'array' | 'object';
  readonly enum?: readonly string[];
  readonly minLength?: number;
  readonly items?: Schema;
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: false;
};
const text: Schema = { type: 'string' },
  nonempty: Schema = { type: 'string', minLength: 1 };
const boolean: Schema = { type: 'boolean' };
const array = (items: Schema): Schema => ({ type: 'array', items });
const strings = array(nonempty);
const object = (properties: Readonly<Record<string, Schema>>): Schema => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const envelope = {
  status: { type: 'string', enum: ['success', 'fail'] } satisfies Schema,
  summary: nonempty,
  artifacts: array(object({ path: nonempty })),
  handoff: text,
};
const blocker = object({
  id: nonempty,
  kind: {
    type: 'string',
    enum: [
      'implementation',
      'test_implementation',
      'check_execution',
      'spec_conflict',
      'ticket_conflict',
      'environment',
      'manual_validation',
      'external_regression',
      'protocol_issue',
    ],
  },
  owner: {
    type: 'string',
    enum: [
      'builder',
      'quality',
      'planner',
      'decomposer',
      'environment',
      'human',
      'external',
    ],
  },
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
});
const schemas = {
  planner: object({ ...envelope, specPath: text, commitMessage: text }),
  scout: object({
    ...envelope,
    findings: array(object({ file: nonempty, note: text })),
  }),
  builder: object({ ...envelope, commitMessage: text }),
  reviewer: object({
    ...envelope,
    approved: boolean,
    findings: array(
      object({ requirement: nonempty, met: boolean, evidence: text }),
    ),
    blocking: array(blocker),
    requiredVerification: array(
      object({
        id: nonempty,
        description: nonempty,
        satisfied: boolean,
        evidence: strings,
      }),
    ),
  }),
  documenter: object({
    ...envelope,
    executionDraftPath: nonempty,
    overviewDraftPath: nonempty,
    documentedFiles: strings,
    commitMessage: text,
  }),
  decomposer: object({
    ...envelope,
    outcome: {
      type: 'string',
      enum: [
        'ready',
        'needs_spec_revision',
        'needs_decision',
        'artifact_error',
      ],
    },
    ticketSetPath: text,
    commitMessage: text,
  }),
};

/** 与发送给 Codex 的同一输出结构核对；不把外部 JSON 直接断言为业务类型。 */
function validate(input: unknown, schema: Schema, path = 'output'): void {
  switch (schema.type) {
    case 'string':
      if (
        typeof input !== 'string' ||
        input.includes('\0') ||
        (schema.minLength && !input.trim()) ||
        (schema.enum && !schema.enum.includes(input))
      )
        throw new TypeError(`${path} 必须是符合约定的文本`);
      break;
    case 'boolean':
      if (typeof input !== 'boolean')
        throw new TypeError(`${path} 必须是布尔值`);
      break;
    case 'array':
      if (!Array.isArray(input) || !schema.items)
        throw new TypeError(`${path} 必须是数组`);
      for (const [index, item] of input.entries())
        validate(item, schema.items, `${path}[${index}]`);
      break;
    case 'object': {
      if (input === null || typeof input !== 'object' || Array.isArray(input))
        throw new TypeError(`${path} 必须是对象`);
      const fields = schema.properties ?? {};
      for (const name of Object.keys(input))
        if (!Object.hasOwn(fields, name))
          throw new TypeError(`${path}.${name} 是未知字段`);
      for (const [name, field] of Object.entries(fields))
        validate(Reflect.get(input, name), field, `${path}.${name}`);
      break;
    }
  }
}
export function roleOutput<R extends keyof RoleOutputs>(role: R) {
  const schema = schemas[role];
  return {
    schema: schemaValue(schema),
    validate(this: void, input: unknown): RoleOutputs[R] {
      validate(input, schema);
      // 已按对应角色的完整 schema 校验每个字段及嵌套值。
      const output = input as RoleOutputs[R];
      if (role === 'decomposer') {
        const decomposed = output as DecomposeOutput;
        if (
          (decomposed.status === 'success') !==
            (decomposed.outcome === 'ready') ||
          (decomposed.outcome === 'ready' && !decomposed.ticketSetPath.trim())
        )
          throw new TypeError(
            'decomposer 只有 ready 且包含任务集合路径才能成功',
          );
      }
      return output;
    },
  };
}

function schemaValue(schema: Schema): WorkflowValue {
  return {
    type: schema.type,
    ...(schema.enum ? { enum: schema.enum } : {}),
    ...(schema.minLength ? { minLength: schema.minLength } : {}),
    ...(schema.items ? { items: schemaValue(schema.items) } : {}),
    ...(schema.properties
      ? {
          properties: Object.fromEntries(
            Object.entries(schema.properties).map(([name, field]) => [
              name,
              schemaValue(field),
            ]),
          ),
        }
      : {}),
    ...(schema.required
      ? { required: schema.required, additionalProperties: false }
      : {}),
  };
}
