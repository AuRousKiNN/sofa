import { Command, Option } from 'commander';
import type {
  WorkflowInput,
  WorkflowOptionRegistrar,
} from '../../workflow-contract.js';
import { WorkflowError } from './types.js';
import type { WorkflowPublicOptions } from './types.js';

export function publicCommand(): Command {
  return new Command()
    .exitOverride()
    .configureOutput({ writeOut() {}, writeErr() {} })
    .helpOption(false)
    .argument('[input...]')
    .option('-h, --help', '显示帮助')
    .option('--cwd <directory>', '选择项目及已有工作树')
    .option('--new-worktree', '规划新工作树')
    .option('--base <ref>', '新工作树起点')
    .option('--branch <name>', '新分支名')
    .option('--worktree-dir <directory>', '新工作树位置')
    .option('--run-id <id>', '允许的入口复用运行 ID')
    .option(
      '--cancel-grace-ms <milliseconds>',
      '取消时 TERM 到 KILL 的宽限毫秒数（0–60000，默认 1000）',
      (text: string) => {
        if (!/^\d+$/.test(text) || Number(text) > 60_000)
          throw new Error('--cancel-grace-ms 必须是 0–60000 的整数');
        return Number(text);
      },
    );
}

/** 首次只解析公共选项以定位项目；完整参数必须再由所选工作流解析。 */
export function parseWorkflowPublicOptions(
  args: readonly string[],
): WorkflowPublicOptions {
  try {
    const command = publicCommand().allowUnknownOption();
    command.parse([...args], { from: 'user' });
    return Object.freeze(command.opts<WorkflowPublicOptions>());
  } catch (cause) {
    throw new WorkflowError(
      'options',
      '',
      null,
      `公共选项解析失败：${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}

export function optionRegistrar(command: Command): WorkflowOptionRegistrar {
  const registrar: WorkflowOptionRegistrar = {
    option(flags, description, parse, defaultValue) {
      if (
        typeof flags !== 'string' ||
        !/^(?:-[a-zA-Z0-9],?\s+)?--[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\s+(?:<[^<>[\]\s]+>|\[[^<>[\]\s]+\]))?$/.test(
          flags,
        )
      )
        throw new Error(`无效选项声明：${String(flags)}`);
      if (
        typeof description !== 'string' ||
        (parse !== undefined && typeof parse !== 'function')
      )
        throw new Error(`无效选项说明或解析函数：${flags}`);
      const option = new Option(flags, description);
      if (
        command.options.some(
          (existing) =>
            existing.long === option.long ||
            existing.attributeName() === option.attributeName() ||
            (option.short !== undefined && existing.short === option.short),
        )
      )
        throw new Error(`选项与公共名称或已有声明重名：${flags}`);
      if (
        ['__proto__', 'constructor', 'prototype'].includes(
          option.attributeName(),
        )
      )
        throw new Error(`保留选项名称：${flags}`);
      if (parse) option.argParser(parse);
      if (defaultValue !== undefined)
        option.default(immutableValue(defaultValue));
      command.addOption(option);
      return registrar;
    },
  };
  return Object.freeze(registrar);
}

/** 选项解析值只接受可固定的普通 JSON 数据，避免共享可变对象影响访问声明。 */
function immutableValue(
  value: unknown,
  ancestors = new Set<object>(),
): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value;
  if (typeof value !== 'object' || ancestors.has(value))
    throw new Error('选项值必须是无循环的普通 JSON 数据');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const items: unknown[] = value;
      return Object.freeze(
        items.map((item) => immutableValue(item, ancestors)),
      );
    }
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    )
      throw new Error('选项值必须是普通 JSON 对象');
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, item]: [string, unknown]) => [
          key,
          immutableValue(item, ancestors),
        ]),
      ),
    );
  } finally {
    ancestors.delete(value);
  }
}

export function parseInput(
  command: Command,
  args: readonly string[],
): {
  input: WorkflowInput;
  publicOptions: WorkflowPublicOptions;
} {
  command.parse([...args], { from: 'user' });
  const all = command.opts<Record<string, unknown>>();
  const publicOptions: Record<string, unknown> = {};
  const business: Record<string, unknown> = {};
  const publicNames = new Set(
    publicCommand().options.map((option) => option.attributeName()),
  );
  for (const [key, value] of Object.entries(all)) {
    if (value !== undefined) {
      if (publicNames.has(key)) publicOptions[key] = value;
      else business[key] = immutableValue(value);
    }
  }
  const common: WorkflowPublicOptions = publicOptions;
  for (const [key, value] of Object.entries(publicOptions))
    if (typeof value === 'string' && (!value.trim() || value.includes('\0')))
      throw new Error(`公共选项 ${key} 不能为空或含 NUL`);
  if (
    !common.newWorktree &&
    (common.base !== undefined ||
      common.branch !== undefined ||
      common.worktreeDir !== undefined)
  )
    throw new Error(
      '--base、--branch、--worktree-dir 必须与 --new-worktree 一起使用',
    );
  return {
    input: Object.freeze({
      positionals: Object.freeze([...command.args]),
      options: Object.freeze(business),
    }),
    publicOptions: Object.freeze(common),
  };
}
