import { Command, CommanderError } from 'commander';
import { ConfigurationError } from '../configuration/index.js';
import type {
  Configuration,
  ConfigurationLayer,
} from '../configuration/index.js';

export interface CliServices {
  withGlobalConfiguration<T>(action: (configuration: Configuration) => T): T;
}
interface ConfigFlags {
  global?: boolean;
  effective?: boolean;
}
function queryLayer(flags: ConfigFlags): ConfigurationLayer | undefined {
  if (flags.global && flags.effective)
    throw new ConfigurationError('', '--global 与 --effective 不能同时使用');
  return flags.global ? 'global' : undefined;
}
function requireGlobal(flags: ConfigFlags): void {
  if (!flags.global)
    throw new ConfigurationError('', '修改配置必须显式指定 --global');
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
/** CLI 集中呈现结构化配置结果与错误；调用完成后由入口设置退出码。 */
export function runCli(args: readonly string[], services: CliServices): number {
  const program = new Command()
    .name('sofa')
    .description('SOFA：面向个人开发的软件工厂工具')
    .helpOption('-h, --help', '显示帮助')
    .allowExcessArguments(false)
    .showHelpAfterError()
    .exitOverride();
  const config = program
    .command('config')
    .description('查看和修改配置（复合值使用 JSON）');
  config
    .command('get <key>')
    .description('查询配置值及各字段来源')
    .option('--global', '只查询全局显式值')
    .option('--effective', '查询生效值及来源（默认）')
    .action((key: string, flags: ConfigFlags) => {
      const layer = queryLayer(flags);
      services.withGlobalConfiguration((configuration) =>
        console.log(JSON.stringify(configuration.get(key, layer), null, 2)),
      );
    });
  config
    .command('list')
    .description('列出配置值及各字段来源')
    .option('--global', '只查询全局显式值')
    .option('--effective', '查询生效值及来源（默认）')
    .action((flags: ConfigFlags) => {
      const layer = queryLayer(flags);
      services.withGlobalConfiguration((configuration) =>
        console.log(JSON.stringify(configuration.list(layer), null, 2)),
      );
    });
  config
    .command('set <key> <json>')
    .description('保存 JSON 编码的显式值')
    .option('--global', '修改全局配置（必须指定）')
    .action((key: string, value: string, flags: ConfigFlags) => {
      requireGlobal(flags);
      const parsed = decode(value);
      services.withGlobalConfiguration((configuration) => {
        configuration.set('global', key, parsed);
        console.log(`已设置全局配置：${key}`);
      });
    });
  config
    .command('unset <key>')
    .description('删除显式配置项及其子项')
    .option('--global', '修改全局配置（必须指定）')
    .action((key: string, flags: ConfigFlags) => {
      requireGlobal(flags);
      services.withGlobalConfiguration((configuration) => {
        configuration.unset('global', key);
        console.log(`已删除全局配置：${key}`);
      });
    });
  try {
    if (args.length === 0) {
      program.outputHelp();
      return 0;
    }
    program.parse([...args], { from: 'user' });
    return 0;
  } catch (error: unknown) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? 0 : 2;
    if (error instanceof ConfigurationError) {
      console.error(error.message);
      return 2;
    }
    console.error('SOFA 操作失败：', error);
    return 1;
  }
}
