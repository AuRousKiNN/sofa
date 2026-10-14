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

export type RoleWorkflow = 'scout' | 'plan' | 'document';
export async function roleWorkflow(
  workflow: RoleWorkflow,
  request: string,
  target: string | undefined,
  capabilities: {
    role(
      role: 'scout' | 'planner' | 'documenter',
      input: string,
    ): Promise<import('../agents/index.js').RoleResult>;
    commit(files: string[], message: string): Promise<void>;
    validate(result: import('../agents/index.js').RoleResult): string[];
  },
): Promise<void> {
  const role =
    workflow === 'plan'
      ? 'planner'
      : workflow === 'document'
        ? 'documenter'
        : 'scout';
  const result = await capabilities.role(
    role,
    `${request}${target ? `\n输出目标（checkout 内绝对路径）：${target}` : ''}`,
  );
  const files = capabilities.validate(result);
  if (workflow !== 'scout')
    await capabilities.commit(
      files,
      `${workflow === 'plan' ? '规格' : '文档'}：${result.summary}`,
    );
}
