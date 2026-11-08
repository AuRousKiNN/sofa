import { Script } from 'node:vm';
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

export class InputError extends Error {}

/** 配置是可信的本地代码；这里只校验表达式语法，不执行检查条件。 */
export function compilePassWhen(expression: string): Script {
  return new Script(
    `"use strict"; const { result, stdout, stderr } = JSON.parse(input);
(${expression}
)`,
    { filename: 'quality.passWhen' },
  );
}
export const roles = [
  'planner',
  'decomposer',
  'builder',
  'reviewer',
  'scout',
  'retro',
] as const;
export type Role = (typeof roles)[number];
export interface AgentSettings {
  fast?: boolean;
  subagents?: boolean;
  model?: string;
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
  promptFile?: string;
  prompt?: string;
}
export interface CheckCommand {
  passWhen?: string;
  name: string;
  command: string;
  args: string[];
  cwd: string;
  timeoutMs?: number;
}
export interface Configuration {
  version: 1;
  project: string | null;
  checkout: string;
  path: string;
  defaults: AgentSettings;
  roles: Partial<Record<Role, AgentSettings>>;
  quality: CheckCommand[];
  maxRepairRounds: number;
  protectedPaths: string[];
  worktree?: {
    create?: { command: string; args: string[] };
  };
}
function object(value: unknown, at: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new InputError(`${at} 必须是对象`);
  return Object.fromEntries(Object.entries(value));
}
function keys(
  value: Record<string, unknown>,
  allowed: string[],
  at: string,
): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) throw new InputError(`${at}.${key} 是未知字段`);
}
function text(value: unknown, at: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0'))
    throw new InputError(`${at} 必须是非空字符串`);
  return value;
}
function strings(value: unknown, at: string): string[] {
  if (!Array.isArray(value)) throw new InputError(`${at} 必须是字符串数组`);
  return value.map((item: unknown) => {
    if (typeof item !== 'string' || item.includes('\0'))
      throw new InputError(`${at} 包含无效字符串`);
    return item;
  });
}
function integer(value: unknown, at: string, min: number): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > 2147483647
  )
    throw new InputError(`${at} 必须是 ${min}–2147483647 的整数`);
  return value;
}
function inside(
  checkout: string,
  value: unknown,
  at: string,
  existing: boolean,
): string {
  const input = text(value, at);
  if (isAbsolute(input)) throw new InputError(`${at} 必须相对 checkout`);
  const path = resolve(checkout, input);
  const tail = relative(checkout, path);
  if (tail === '..' || tail.startsWith('../'))
    throw new InputError(`${at} 超出 checkout`);
  if (existing) {
    const actual = realpathSync(path);
    const actualTail = relative(checkout, actual);
    if (actualTail === '..' || actualTail.startsWith('../'))
      throw new InputError(`${at} 的符号链接超出 checkout`);
    return actual;
  }
  return path;
}
function settings(value: unknown, checkout: string, at: string): AgentSettings {
  const raw = object(value, at);
  keys(
    raw,
    ['model', 'reasoningEffort', 'fast', 'promptFile', 'subagents'],
    at,
  );
  const result: AgentSettings = {};
  if (raw.fast !== undefined) {
    if (typeof raw.fast !== 'boolean')
      throw new InputError(`${at}.fast 必须是布尔值`);
    result.fast = raw.fast;
  }
  if (raw.subagents !== undefined) {
    if (typeof raw.subagents !== 'boolean')
      throw new InputError(`${at}.subagents 必须是布尔值`);
    result.subagents = raw.subagents;
  }
  if (raw.model !== undefined) result.model = text(raw.model, `${at}.model`);
  if (raw.reasoningEffort !== undefined) {
    const effort = raw.reasoningEffort;
    if (
      effort !== 'minimal' &&
      effort !== 'low' &&
      effort !== 'medium' &&
      effort !== 'high' &&
      effort !== 'xhigh'
    )
      throw new InputError(`${at}.reasoningEffort 无效`);
    result.reasoningEffort = effort;
  }
  if (raw.promptFile !== undefined && raw.promptFile !== null) {
    result.promptFile = inside(
      checkout,
      raw.promptFile,
      `${at}.promptFile`,
      true,
    );
    result.prompt = readFileSync(result.promptFile, 'utf8');
  }
  return result;
}
/** 显式读取一次；执行使用已读取快照，不记录环境凭据。 */
export function loadConfiguration(directory: string): Configuration {
  try {
    const checkout = realpathSync(resolve(directory));
    if (!statSync(checkout).isDirectory())
      throw new InputError('checkout 必须是目录');
    const path = resolve(checkout, 'sofa.json');
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const raw = object(parsed, 'sofa.json');
    keys(
      raw,
      [
        'version',
        'project',
        'worktree',
        'defaults',
        'roles',
        'quality',
        'maxRepairRounds',
        'protectedPaths',
      ],
      'sofa.json',
    );
    if (raw.version !== 1) throw new InputError('sofa.json.version 必须为 1');
    const project =
      raw.project === undefined || raw.project === null
        ? null
        : text(raw.project, 'project');
    if (project !== null && project !== project.trim())
      throw new InputError('project 不能包含首尾空白');
    let worktree: Configuration['worktree'];
    if (raw.worktree !== undefined) {
      const item = object(raw.worktree, 'worktree');
      keys(item, ['create'], 'worktree');
      worktree = {};
      if (item.create !== undefined) {
        const command = object(item.create, 'worktree.create');
        keys(command, ['command', 'args'], 'worktree.create');
        const args = strings(command.args, 'worktree.create.args');
        for (const placeholder of ['{branch}', '{path}'])
          if (args.filter((arg) => arg === placeholder).length !== 1)
            throw new InputError(
              `worktree.create.args 必须包含一次完整的 ${placeholder}`,
            );
        for (const arg of args)
          if (
            arg !== '{branch}' &&
            arg !== '{path}' &&
            /\{[A-Za-z_][A-Za-z0-9_-]*/.test(arg)
          )
            throw new InputError(`worktree.create.args 包含无效占位符：${arg}`);
        worktree.create = {
          command: text(command.command, 'worktree.create.command'),
          args,
        };
      }
    }
    const defaults = {
      subagents: true,
      ...settings(raw.defaults ?? {}, checkout, 'defaults'),
    };
    const configuredRoles = object(raw.roles ?? {}, 'roles');
    keys(configuredRoles, [...roles], 'roles');
    const roleSettings: Configuration['roles'] = {};
    for (const role of roles)
      if (configuredRoles[role] !== undefined)
        roleSettings[role] = {
          ...defaults,
          ...settings(configuredRoles[role], checkout, `roles.${role}`),
        };
    roleSettings.retro ??= { ...defaults };
    if (!Array.isArray(raw.quality) || raw.quality.length === 0)
      throw new InputError('quality 必须包含至少一个检查命令');
    const names = new Set<string>();
    const quality = raw.quality.map(
      (value: unknown, index: number): CheckCommand => {
        const at = `quality[${index}]`,
          item = object(value, at);
        keys(
          item,
          ['name', 'command', 'args', 'cwd', 'timeoutMs', 'passWhen'],
          at,
        );
        const name = text(item.name, `${at}.name`);
        if (names.has(name)) throw new InputError(`${at}.name 重复：${name}`);
        names.add(name);
        const cwd = inside(checkout, item.cwd ?? '.', `${at}.cwd`, true);
        if (!statSync(cwd).isDirectory())
          throw new InputError(`${at}.cwd 必须是目录`);
        const passWhen =
          item.passWhen === undefined || item.passWhen === null
            ? undefined
            : text(item.passWhen, `${at}.passWhen`);
        if (passWhen !== undefined) {
          try {
            compilePassWhen(passWhen);
          } catch (cause) {
            throw new InputError(`${at}.passWhen 表达式语法无效`, { cause });
          }
        }
        return {
          ...(passWhen === undefined ? {} : { passWhen }),
          name,
          command: text(item.command, `${at}.command`),
          args: strings(item.args ?? [], `${at}.args`),
          cwd,
          ...(item.timeoutMs === undefined || item.timeoutMs === null
            ? {}
            : { timeoutMs: integer(item.timeoutMs, `${at}.timeoutMs`, 1) }),
        };
      },
    );
    const protectedPaths = strings(
      raw.protectedPaths ?? [],
      'protectedPaths',
    ).map((value) => inside(checkout, value, 'protectedPaths', false));
    return {
      version: 1,
      project,
      ...(worktree === undefined ? {} : { worktree }),
      checkout,
      path,
      defaults,
      roles: roleSettings,
      quality,
      maxRepairRounds: integer(raw.maxRepairRounds ?? 2, 'maxRepairRounds', 0),
      protectedPaths,
    };
  } catch (cause) {
    if (cause instanceof InputError) throw cause;
    throw new InputError(`无法读取 checkout 配置：${directory}/sofa.json`, {
      cause,
    });
  }
}

/** 创建完整可编辑模板；排他创建避免覆盖已有文件或符号链接。 */
export function setupConfiguration(directory: string): { path: string } {
  try {
    const checkout = realpathSync(resolve(directory));
    if (!statSync(checkout).isDirectory())
      throw new InputError('checkout 必须是目录');
    const path = resolve(checkout, 'sofa.json');
    const configuration = {
      version: 1,
      project: null,
      worktree: {
        create: {
          command: 'node',
          args: [
            '-e',
            'console.error("请先配置 sofa.json 中的 worktree.create 项目工作树创建命令"); process.exit(1)',
            '--',
            '{branch}',
            '{path}',
          ],
        },
      },
      defaults: {
        model: 'gpt-6.1-sol',
        reasoningEffort: 'medium',
        fast: false,
        promptFile: null,
        subagents: true,
      },
      roles: {
        planner: {
          model: 'gpt-6-astra',
          reasoningEffort: 'high',
          fast: false,
          promptFile: null,
          subagents: true,
        },
        decomposer: {
          model: 'gpt-6-astra',
          reasoningEffort: 'high',
          fast: false,
          promptFile: null,
          subagents: true,
        },
        builder: {
          model: 'gpt-6.1-sol',
          reasoningEffort: 'medium',
          fast: false,
          promptFile: null,
          subagents: true,
        },
        reviewer: {
          model: 'gpt-6-astra',
          reasoningEffort: 'medium',
          fast: false,
          promptFile: null,
          subagents: true,
        },
        retro: {
          model: 'gpt-6.1-sol',
          reasoningEffort: 'medium',
          fast: false,
          promptFile: null,
          subagents: true,
        },
        scout: {
          model: 'gpt-6-sol',
          reasoningEffort: 'high',
          fast: false,
          promptFile: null,
          subagents: true,
        },
      },
      quality: [
        {
          name: '待配置质量检查',
          command: 'node',
          args: [
            '-e',
            'console.error("请先确认并配置 sofa.json 中的 quality 命令"); process.exit(1)',
          ],
          cwd: '.',
          timeoutMs: null,
          passWhen: null,
        },
      ],
      maxRepairRounds: 2,
      protectedPaths: [],
    };
    writeFileSync(path, JSON.stringify(configuration, null, 2) + '\n', {
      flag: 'wx',
    });
    return { path };
  } catch (cause) {
    if (cause instanceof InputError) throw cause;
    if (cause instanceof Error && 'code' in cause && cause.code === 'EEXIST')
      throw new InputError('sofa.json 已存在，保留原配置；请编辑现有文件', {
        cause,
      });
    throw new InputError(`无法创建 checkout 配置：${directory}/sofa.json`, {
      cause,
    });
  }
}
