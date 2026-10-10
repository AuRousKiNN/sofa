import { Command, CommanderError } from 'commander';

/**
 * 执行 CLI 并呈现结果；帮助返回 0，参数错误返回 2，其他异常返回 1。
 * 不直接退出进程，入口负责在调用完成后设置退出码。
 */
export function runCli(args: readonly string[]): number {
  const program = new Command()
    .name('sofa')
    .description('SOFA：面向个人开发的软件工厂工具')
    .helpOption('-h, --help', '显示帮助')
    .allowExcessArguments(false)
    .showHelpAfterError()
    .exitOverride();

  try {
    program.parse([...args], { from: 'user' });
    if (args.length === 0) {
      program.outputHelp();
    }
    return 0;
  } catch (error: unknown) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? 0 : 2;
    }
    console.error('SOFA 启动失败：', error);
    return 1;
  }
}
