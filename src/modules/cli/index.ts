import { resolve } from 'node:path';
import { Command, CommanderError } from 'commander';
import { ConfigurationError } from '../configuration/index.js';
import type {
  Configuration,
  ConfigurationLayer,
} from '../configuration/index.js';
import { ProjectError } from '../projects/index.js';
import type { Projects } from '../projects/index.js';
import { WorkflowError } from '../workflows/index.js';
import type { WorkflowDescriptor } from '../workflows/index.js';

export interface CliServices {
  listWorkflows(
    directory: string,
    requiredProject: boolean,
  ): Promise<readonly WorkflowDescriptor[]>;
  withGlobalConfiguration<T>(action: (configuration: Configuration) => T): T;
  withConfiguration<T>(
    directory: string,
    requiredProject: boolean,
    action: (configuration: Configuration) => T,
  ): Promise<T>;
  withProjects<T>(action: (projects: Projects) => T | Promise<T>): Promise<T>;
}
interface ConfigFlags {
  global?: boolean;
  project?: boolean;
  effective?: boolean;
  cwd?: string;
}
function queryLayer(flags: ConfigFlags): ConfigurationLayer | undefined {
  if ([flags.global, flags.project, flags.effective].filter(Boolean).length > 1)
    throw new ConfigurationError(
      '',
      '--global、--project 与 --effective 不能同时使用',
    );
  if (flags.global && flags.cwd !== undefined)
    throw new ConfigurationError('', '--global 不接受 --cwd');
  return flags.global ? 'global' : flags.project ? 'project' : undefined;
}
function mutationLayer(flags: ConfigFlags): ConfigurationLayer {
  const layer = queryLayer(flags);
  if (!layer)
    throw new ConfigurationError(
      '',
      '修改配置必须显式指定 --global 或 --project',
    );
  return layer;
}
function decode(value: string): unknown {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed;
  } catch (cause) {
    throw new ConfigurationError(
      '',
      '值必须是 JSON；字符串须带 JSON 双引号，复合值使用 JSON 对象或数组',
      { cause },
    );
  }
}
/** CLI 集中呈现结构化结果与错误，等待操作及收尾后由入口设置退出码。 */
export async function runCli(
  args: readonly string[],
  services: CliServices,
): Promise<number> {
  const startupDirectory = process.cwd();
  function directory(cwd?: string): string {
    if (cwd !== undefined && (!cwd.trim() || cwd.includes('\0')))
      throw new ConfigurationError('', '--cwd 必须是有效目录路径');
    return resolve(startupDirectory, cwd ?? '.');
  }
  async function configuration<T>(
    flags: ConfigFlags,
    action: (configuration: Configuration) => T,
  ): Promise<T> {
    if (flags.global) return services.withGlobalConfiguration(action);
    return services.withConfiguration(
      directory(flags.cwd),
      flags.project === true || flags.cwd !== undefined,
      action,
    );
  }
  const program = new Command()
    .name('sofa')
    .description('SOFA：面向个人开发的软件工厂工具')
    .helpOption('-h, --help', '显示帮助')
    .allowExcessArguments(false)
    .showHelpAfterError()
    .exitOverride();
  program
    .command('workflow')
    .description('发现独立维护的工作流源码')
    .command('list')
    .description('列出全局和项目工作流及其来源')
    .option('--cwd <目录>', '选择项目或关联工作树')
    .action(async (flags: { cwd?: string }) => {
      const entries = await services.listWorkflows(
        directory(flags.cwd),
        flags.cwd !== undefined,
      );
      if (entries.length === 0) console.log('未发现工作流');
      else
        for (const entry of entries)
          console.log(`${entry.reference}\t${entry.path}`);
    });
  const project = program
    .command('project')
    .description('显式初始化或重新关联项目共享安装');
  project
    .command('init')
    .description('初始化或补齐共享安装，保留已有配置和源码')
    .option('--cwd <目录>', '选择仓库或关联工作树')
    .option('--new-identity', '复制目录作为新项目，保留配置并创建新身份')
    .action(async (flags: { cwd?: string; newIdentity?: boolean }) => {
      const path = directory(flags.cwd);
      const result = await services.withProjects((projects) =>
        projects.initialize(path, { newIdentity: flags.newIdentity ?? false }),
      );
      console.log(
        `项目已初始化：${result.projectId}\n共享安装：${result.installationPath}`,
      );
    });
  project
    .command('relink')
    .description('使用已有项目库重新登记，保留身份和本机历史')
    .option('--cwd <目录>', '选择移动或复制后的仓库')
    .option('--move', '原位置仍存在时，明确迁移原项目身份')
    .action(async (flags: { cwd?: string; move?: boolean }) => {
      const path = directory(flags.cwd);
      const result = await services.withProjects((projects) =>
        projects.relink(path, { move: flags.move ?? false }),
      );
      console.log(
        `项目已重新关联：${result.projectId}\n共享安装：${result.installationPath}`,
      );
    });
  const config = program
    .command('config')
    .description('查看和修改配置（复合值使用 JSON）');
  function flags(command: Command, query: boolean): Command {
    command
      .option('--global', '全局显式配置')
      .option('--project', '项目显式配置')
      .option('--cwd <目录>', '选择项目（相对于启动目录）');
    if (query) command.option('--effective', '生效值及来源（默认）');
    return command;
  }
  flags(
    config.command('get <key>').description('查询配置值及各字段来源'),
    true,
  ).action(async (key: string, flags: ConfigFlags) => {
    const layer = queryLayer(flags);
    await configuration(flags, (configuration) =>
      console.log(JSON.stringify(configuration.get(key, layer), null, 2)),
    );
  });
  flags(
    config.command('list').description('列出配置值及各字段来源'),
    true,
  ).action(async (flags: ConfigFlags) => {
    const layer = queryLayer(flags);
    await configuration(flags, (configuration) =>
      console.log(JSON.stringify(configuration.list(layer), null, 2)),
    );
  });
  flags(
    config.command('set <key> <json>').description('保存 JSON 编码的显式值'),
    false,
  ).action(async (key: string, value: string, flags: ConfigFlags) => {
    const layer = mutationLayer(flags);
    const parsed = decode(value);
    await configuration(flags, (configuration) => {
      configuration.set(layer, key, parsed);
      console.log(`已设置${layer === 'global' ? '全局' : '项目'}配置：${key}`);
    });
  });
  flags(
    config.command('unset <key>').description('删除显式配置项及其子项'),
    false,
  ).action(async (key: string, flags: ConfigFlags) => {
    const layer = mutationLayer(flags);
    await configuration(flags, (configuration) => {
      configuration.unset(layer, key);
      console.log(`已删除${layer === 'global' ? '全局' : '项目'}配置：${key}`);
    });
  });
  try {
    if (args.length === 0) {
      program.outputHelp();
      return 0;
    }
    await program.parseAsync([...args], { from: 'user' });
    return 0;
  } catch (error: unknown) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? 0 : 2;
    if (
      error instanceof ConfigurationError ||
      error instanceof ProjectError ||
      error instanceof WorkflowError
    ) {
      console.error(error.message);
      return 2;
    }
    console.error('SOFA 操作失败：', error);
    return 1;
  }
}
