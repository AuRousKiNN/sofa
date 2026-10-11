import { ConfigurationError } from './types.js';
import type {
  ConfigurationObject,
  ConfigurationValue,
  EffectiveConfiguration,
} from './types.js';

interface Leaf {
  readonly kind: 'leaf';
  parse(value: unknown, key: string): ConfigurationValue;
}
interface ObjectSchema {
  readonly kind: 'object';
  readonly fields: Readonly<Record<string, Schema>>;
}
interface Dictionary {
  readonly kind: 'dictionary';
  readonly entry: Schema;
}
type Schema = Leaf | ObjectSchema | Dictionary;
const fail = (key: string, message: string): never => {
  throw new ConfigurationError(key, message);
};
export function isObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}
const string: Leaf = {
  kind: 'leaf',
  parse(value, key) {
    if (typeof value !== 'string' || !value.trim() || value.includes('\0'))
      return fail(key, '必须是非空字符串');
    return value;
  },
};
const boolean: Leaf = {
  kind: 'leaf',
  parse(value, key) {
    if (typeof value !== 'boolean') return fail(key, '必须是布尔值');
    return value;
  },
};
function enumeration(values: readonly ConfigurationValue[]): Leaf {
  return {
    kind: 'leaf',
    parse(value, key) {
      if (!values.some((item) => item === value))
        return fail(key, `允许值：${JSON.stringify(values)}`);
      // 只有已匹配的字符串或布尔枚举才能到达这里。
      return value as ConfigurationValue;
    },
  };
}
function integer(max = Number.MAX_SAFE_INTEGER): Leaf {
  return {
    kind: 'leaf',
    parse(value, key) {
      if (
        typeof value !== 'number' ||
        !Number.isSafeInteger(value) ||
        value < 1 ||
        value > max
      )
        return fail(key, `必须是 1–${max} 的整数`);
      return value;
    },
  };
}
function array(item: Leaf, nonempty = false): Leaf {
  return {
    kind: 'leaf',
    parse(value, key) {
      if (!Array.isArray(value) || (nonempty && value.length === 0))
        return fail(key, nonempty ? '必须是非空数组' : '必须是数组');
      return value.map((value: unknown, index: number) =>
        item.parse(value, `${key}[${index}]`),
      );
    },
  };
}
const path: Leaf = {
  kind: 'leaf',
  parse(value, key) {
    const parsed = string.parse(value, key);
    if (
      typeof parsed !== 'string' ||
      parsed.startsWith('/') ||
      parsed.includes('\\') ||
      parsed.split('/').some((part) => part === '..' || part === '.') ||
      /^[A-Za-z]:/.test(parsed)
    )
      return fail(key, '必须是工作区相对路径或 glob，不允许目录穿越');
    return parsed;
  },
};
const paths = array(path);
const writes: Leaf = {
  kind: 'leaf',
  parse: (value, key) => (value === null ? null : paths.parse(value, key)),
};
const argv: Leaf = {
  kind: 'leaf',
  parse(value, key) {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.some(
        (item: unknown) => typeof item !== 'string' || item.includes('\0'),
      ) ||
      typeof value[0] !== 'string' ||
      !value[0].trim()
    )
      return fail(key, '必须是非空 argv 字符串数组，首项为可执行程序');
    return value.map((item: unknown) => {
      if (typeof item !== 'string') return fail(key, 'argv 类型错误');
      return item;
    });
  },
};
const object = (fields: ObjectSchema['fields']): ObjectSchema => ({
  kind: 'object',
  fields,
});
const dictionary = (entry: Schema): Dictionary => ({
  kind: 'dictionary',
  entry,
});
const subagents = object({
  enabled: boolean,
  max_concurrent: integer(6),
  role: {
    kind: 'leaf',
    parse(value, key) {
      const parsed = string.parse(value, key);
      if (
        typeof parsed !== 'string' ||
        !/^[A-Za-z][A-Za-z0-9_-]*$/.test(parsed)
      )
        return fail(key, '角色名格式错误');
      return parsed;
    },
  },
  config_file: path,
});
const thinking = enumeration([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
]);
const agentFields = { model: string, thinking, subagents, writes };
export const roles = [
  'planner',
  'decomposer',
  'builder',
  'scout',
  'reviewer',
  'documenter',
] as const;
const agentSchemas = Object.fromEntries(
  roles.map((role) => [role, object(agentFields)]),
);
const schema = object({
  defaults: object({ ...agentFields, protected_files: paths }),
  agents: object(agentSchemas),
  codex: object({
    fast_mode: boolean,
    auth: enumeration(['cli', 'api_key']),
    approval_mode: enumeration(['auto_review']),
    turn_timeout_s: integer(),
    startup_timeout_s: integer(),
    shutdown_grace_s: integer(),
    command_network_access: enumeration([false]),
  }),
  quality: object({
    checks: dictionary(
      object({
        argv,
        area: enumeration(['frontend', 'backend']),
        operation: enumeration(['lint', 'typecheck', 'build']),
        timeout_seconds: integer(),
      }),
    ),
    not_applicable: dictionary(string),
  }),
  workspace: object({ prepare: array(argv) }),
});
function child(node: Schema, part: string, key: string): Schema {
  if (
    !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(part) ||
    ['constructor', 'prototype', '__proto__'].includes(part)
  )
    return fail(key, '配置键格式错误');
  const next =
    node.kind === 'object'
      ? Object.hasOwn(node.fields, part)
        ? node.fields[part]
        : undefined
      : node.kind === 'dictionary'
        ? node.entry
        : undefined;
  if (!next) return fail(key, '未知配置键');
  return next;
}
function nodeFor(key: string): Schema {
  if (!key) return schema;
  return key
    .split('.')
    .reduce<Schema>((node, part) => child(node, part, key), schema);
}
export function validateKey(key: string): void {
  nodeFor(key);
}
export function flatten(
  key: string,
  value: unknown,
): Map<string, ConfigurationValue> {
  const result = new Map<string, ConfigurationValue>();
  function visit(node: Schema, value: unknown, key: string) {
    if (node.kind === 'leaf') {
      result.set(key, node.parse(value, key));
      return;
    }
    if (!isObject(value)) return fail(key, '必须是对象');
    for (const [part, field] of Object.entries(value))
      visit(
        child(node, part, key ? `${key}.${part}` : part),
        field,
        key ? `${key}.${part}` : part,
      );
  }
  visit(nodeFor(key), value, key);
  return result;
}
function validateStructure(node: Schema, value: unknown, key: string): void {
  if (node.kind === 'leaf') {
    node.parse(value, key);
    return;
  }
  if (!isObject(value)) return fail(key, '缺少必需配置对象');
  if (node.kind === 'object') {
    for (const part of Object.keys(node.fields)) {
      if (!Object.hasOwn(value, part))
        return fail(key ? `${key}.${part}` : part, '缺少必需配置');
    }
  }
  for (const [part, field] of Object.entries(value))
    validateStructure(
      child(node, part, key ? `${key}.${part}` : part),
      field,
      key ? `${key}.${part}` : part,
    );
}
export function validateComplete(
  value: unknown,
): asserts value is EffectiveConfiguration {
  validateStructure(schema, value, '');
}
export function validateQualityStructure(
  value: unknown,
): asserts value is EffectiveConfiguration['quality'] {
  validateStructure(child(schema, 'quality', 'quality'), value, 'quality');
}
export function nest(
  entries: ReadonlyMap<string, ConfigurationValue>,
): ConfigurationObject {
  const root: Record<string, ConfigurationValue> = {};
  for (const [key, value] of entries) {
    const parts = key.split('.');
    let current = root;
    for (const [index, part] of parts.entries()) {
      if (index === parts.length - 1) current[part] = structuredClone(value);
      else {
        const next = current[part] ?? {};
        if (!isObject(next)) return fail(key, '配置结构冲突');
        current[part] = next;
        // nest 只接收经过 schema 校验的叶字段；这里是新建的可变对象。
        current = next;
      }
    }
  }
  return root;
}
export function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}
