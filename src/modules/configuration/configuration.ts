import type { StorageDatabase } from '../storage/index.js';
import { initialConfiguration } from './initial.js';
import {
  initializeConfiguration,
  mutateConfiguration,
  readConfiguration,
} from './repository.js';
import {
  flatten,
  freeze,
  nest,
  roles,
  validateComplete,
  validateKey,
} from './schema.js';
import { ConfigurationError } from './types.js';
import type {
  ConfigurationLayer,
  ConfigurationQuery,
  ConfigurationSnapshot,
  ConfigurationSource,
  ConfigurationValue,
  EffectiveConfiguration,
} from './types.js';

export interface ConfigurationOptions {
  /** 连接由调用者创建、兼容检查并负责关闭。创建配置能力时显式初始化全局初始值。 */
  readonly globalDatabase: StorageDatabase;
  readonly projectDatabase?: StorageDatabase;
}
export interface SnapshotOptions {
  /** quality/build 等预检需要质量命令；纯角色调用可明确关闭此项。默认检查。 */
  readonly requireQuality?: boolean;
}
export interface Configuration {
  /** 点分键可指向对象。复合值按字段合并；数组和 null 写入限制整体替换。 */
  set(layer: ConfigurationLayer, key: string, value: unknown): void;
  /** 删除该字段及子字段，幂等；全局缺失不会重新填入初始值。 */
  unset(layer: ConfigurationLayer, key: string): void;
  /** 未指定 layer 时返回生效值；显式查询不补齐继承项。查询允许不完整配置。 */
  get(key: string, layer?: ConfigurationLayer): ConfigurationQuery;
  list(layer?: ConfigurationLayer): ConfigurationQuery;
  /** 校验完整字段和权限，复制并冻结本次快照；参数不写回。失败抛 ConfigurationError。 */
  snapshot(
    parameters?: unknown,
    options?: SnapshotOptions,
  ): ConfigurationSnapshot;
}
interface Resolved {
  entries: Map<string, ConfigurationValue>;
  sources: Map<string, ConfigurationSource>;
}
function resolve(
  global: ReadonlyMap<string, ConfigurationValue>,
  project = new Map<string, ConfigurationValue>(),
  parameters = new Map<string, ConfigurationValue>(),
): Resolved {
  const entries = new Map<string, ConfigurationValue>();
  const sources = new Map<string, ConfigurationSource>();
  for (const [source, layer] of [
    ['global', global],
    ['project', project],
    ['parameters', parameters],
  ] as const) {
    for (const [key, value] of layer) {
      entries.set(key, value);
      sources.set(key, source);
    }
  }
  // defaults 是配置内部的角色模板；值仍来自上述三个层中的显式叶字段。
  for (const role of roles)
    for (const [key, value] of [...entries]) {
      if (!key.startsWith('defaults.') || key === 'defaults.protected_files')
        continue;
      const target = `agents.${role}.${key.slice('defaults.'.length)}`;
      if (!entries.has(target)) {
        entries.set(target, value);
        const source = sources.get(key);
        if (source) sources.set(target, source);
      }
    }
  return { entries, sources };
}
function permissionError(key: string): never {
  throw new ConfigurationError(
    key,
    '不能扩大本机全局配置授予的权限；请显式修改全局授权',
  );
}
function same(key: string, base: Resolved, next: Resolved): void {
  if (!base.entries.has(key) || base.entries.get(key) !== next.entries.get(key))
    permissionError(key);
}
function strings(
  value: ConfigurationValue | undefined,
): readonly string[] | undefined {
  if (
    !Array.isArray(value) ||
    !value.every((item: unknown) => typeof item === 'string')
  )
    return undefined;
  // 已逐项检查字符串数组。
  return value;
}
function covered(path: string, grants: readonly string[]): boolean {
  return grants.some(
    (grant) =>
      grant === path ||
      (grant.endsWith('/') && !/[?*[]/.test(grant) && path.startsWith(grant)),
  );
}
function restrictPermissions(base: Resolved, next: Resolved): void {
  const protectedKey = 'defaults.protected_files';
  const protectedBase = strings(base.entries.get(protectedKey));
  const protectedNext = strings(next.entries.get(protectedKey));
  if (
    !protectedBase ||
    !protectedNext ||
    protectedBase.some((path) => !protectedNext.includes(path))
  )
    permissionError(protectedKey);
  for (const prefix of ['defaults', ...roles.map((role) => `agents.${role}`)]) {
    const writesKey = `${prefix}.writes`;
    const grant = base.entries.get(writesKey);
    const requested = next.entries.get(writesKey);
    if (grant !== null) {
      const grants = strings(grant),
        requests = strings(requested);
      if (
        !grants ||
        !requests ||
        requests.some((path) => !covered(path, grants))
      )
        permissionError(writesKey);
    }
    const enabledKey = `${prefix}.subagents.enabled`;
    if (
      next.entries.get(enabledKey) === true &&
      base.entries.get(enabledKey) !== true
    )
      permissionError(enabledKey);
    const maxKey = `${prefix}.subagents.max_concurrent`;
    const max = base.entries.get(maxKey),
      requestedMax = next.entries.get(maxKey);
    if (
      typeof max !== 'number' ||
      typeof requestedMax !== 'number' ||
      requestedMax > max
    )
      permissionError(maxKey);
    for (const field of ['role', 'config_file'])
      same(`${prefix}.subagents.${field}`, base, next);
  }
  same('codex.approval_mode', base, next);
  same('codex.command_network_access', base, next);
}
function validatePolicy(
  entries: ReadonlyMap<string, ConfigurationValue>,
): void {
  if (entries.get('defaults.subagents.enabled') === true)
    throw new ConfigurationError(
      'defaults.subagents.enabled',
      '只能按 planner/scout/decomposer 显式开启委派',
    );
  for (const role of ['builder', 'reviewer', 'documenter'])
    if (entries.get(`agents.${role}.subagents.enabled`) === true)
      throw new ConfigurationError(
        `agents.${role}.subagents.enabled`,
        '该角色禁止委派',
      );
}
function validateQuality(config: EffectiveConfiguration): void {
  const checks = config.quality.checks;
  const excluded = config.quality.not_applicable;
  if (Object.hasOwn(excluded, 'test'))
    throw new ConfigurationError(
      'quality.not_applicable.test',
      'test 为必跑检查，不能声明不适用',
    );
  for (const name of Object.keys(excluded))
    if (!Object.hasOwn(checks, name))
      throw new ConfigurationError(
        `quality.not_applicable.${name}`,
        '必须引用已登记检查',
      );
  for (const name of ['test', 'lint', 'typecheck', 'build'])
    if (!Object.hasOwn(checks, name))
      throw new ConfigurationError(
        `quality.checks.${name}`,
        '缺少必需检查；不适用须保留登记并填写理由',
      );
  for (const [name, spec] of Object.entries(checks)) {
    if (Object.hasOwn(excluded, name)) continue;
    if (
      spec.argv[0]?.split('/').at(-1) === 'echo' &&
      spec.argv.slice(1).some((arg) => /^\s*placeholder\b/i.test(arg))
    )
      throw new ConfigurationError(
        `quality.checks.${name}.argv`,
        '仍为占位命令，必须配置真实检查',
      );
  }
}
function query(resolved: Resolved, key = ''): ConfigurationQuery {
  const entries = new Map(
    [...resolved.entries].filter(
      ([item]) => !key || item === key || item.startsWith(`${key}.`),
    ),
  );
  return freeze({
    values: nest(entries),
    sources: Object.fromEntries(
      [...resolved.sources].filter(([item]) => entries.has(item)),
    ),
  });
}

export function createConfiguration(
  options: ConfigurationOptions,
): Configuration {
  if (
    options.globalDatabase.scope !== 'global' ||
    (options.projectDatabase && options.projectDatabase.scope !== 'project')
  )
    throw new TypeError('配置连接的 global/project scope 不匹配');
  initializeConfiguration(
    options.globalDatabase,
    flatten('', initialConfiguration),
  );
  function database(layer: ConfigurationLayer): StorageDatabase {
    if (layer === 'global') return options.globalDatabase;
    if (!options.projectDatabase)
      throw new ConfigurationError('', '未提供项目配置库');
    return options.projectDatabase;
  }
  function current(): {
    global: Map<string, ConfigurationValue>;
    project: Map<string, ConfigurationValue>;
  } {
    return {
      global: readConfiguration(options.globalDatabase),
      project: options.projectDatabase
        ? readConfiguration(options.projectDatabase)
        : new Map<string, ConfigurationValue>(),
    };
  }
  function change(
    layer: ConfigurationLayer,
    key: string,
    values?: ReadonlyMap<string, ConfigurationValue>,
  ): void {
    if (!key) throw new ConfigurationError('', '修改必须指定配置键');
    validateKey(key);
    const target = database(layer);
    const global =
      layer === 'project'
        ? readConfiguration(options.globalDatabase)
        : undefined;
    mutateConfiguration(target, (repo) => {
      const candidate = repo.read();
      if (values)
        for (const [item, value] of values) candidate.set(item, value);
      else
        for (const item of candidate.keys())
          if (item === key || item.startsWith(`${key}.`))
            candidate.delete(item);
      const resolved =
        layer === 'project' && global
          ? resolve(global, candidate)
          : resolve(candidate);
      validatePolicy(resolved.entries);
      // unset 必须允许逐项清除全局收紧后残留的项目覆盖。
      if (global && values) restrictPermissions(resolve(global), resolved);
      if (values) repo.write(values);
      else repo.unset(key);
    });
  }
  return {
    set(layer, key, value) {
      change(layer, key, flatten(key, value));
    },
    unset(layer, key) {
      change(layer, key);
    },
    get(key, layer) {
      if (!key) throw new ConfigurationError('', 'get 必须指定配置键');
      validateKey(key);
      if (layer) {
        const entries = readConfiguration(database(layer));
        return query(
          {
            entries,
            sources: new Map([...entries.keys()].map((key) => [key, layer])),
          },
          key,
        );
      }
      const { global, project } = current();
      return query(resolve(global, project), key);
    },
    list(layer) {
      if (layer) {
        const entries = readConfiguration(database(layer));
        return query({
          entries,
          sources: new Map([...entries.keys()].map((key) => [key, layer])),
        });
      }
      const { global, project } = current();
      return query(resolve(global, project));
    },
    snapshot(parameters = {}, snapshotOptions = {}) {
      const { global, project } = current();
      const base = resolve(global);
      const projectValues = resolve(global, project);
      if (project.size) restrictPermissions(base, projectValues);
      const resolved = resolve(global, project, flatten('', parameters));
      restrictPermissions(base, resolved);
      validatePolicy(resolved.entries);
      // 空字典只表达结构，不携带默认业务值或虚构来源。
      const complete = nest(
        new Map<string, ConfigurationValue>([
          ['quality.not_applicable', {}],
          ...resolved.entries,
        ]),
      );
      validateComplete(complete);
      const config = complete;
      if (snapshotOptions.requireQuality !== false) validateQuality(config);
      return freeze({
        values: config,
        sources: Object.fromEntries(resolved.sources),
      });
    },
  };
}
