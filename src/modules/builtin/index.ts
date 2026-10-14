import type { CheckCommand } from '../settings/index.js';
import type { CommandResult } from '../commands/index.js';
export interface QualityResult {
  passed: boolean | null;
  checks: { name: string; result: CommandResult }[];
}
/** 非零退出属于完整业务结果；仍执行后续全部配置检查。 */
export async function quality(
  commands: readonly CheckCommand[],
  execute: (command: CheckCommand, ordinal: number) => Promise<CommandResult>,
  partial: QualityResult,
): Promise<QualityResult> {
  for (const [ordinal, command] of commands.entries()) {
    const result = await execute(command, ordinal);
    partial.checks.push({ name: command.name, result });
    if (result.status !== 'exited' || result.cleanupErrors.length)
      throw new Error(
        `检查 ${command.name} 技术中断：${result.error ?? result.cleanupErrors.join('；')}`,
      );
  }
  partial.passed = partial.checks.every((check) => check.result.exitCode === 0);
  return partial;
}
export type { CheckCommand } from '../settings/index.js';
