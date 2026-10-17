import type { RoleResult } from '../agents/index.js';
import type { CheckCommand } from '../settings/index.js';
import type { CommandResult, CommandInput } from '../commands/index.js';
export interface QualityResult {
  passed: boolean | null;
  checks: {
    name: string;
    result: CommandResult;
    command?: CommandInput;
    stdout?: string;
    stderr?: string;
  }[];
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

export type RoleWorkflow = 'scout' | 'plan' | 'decompose' | 'document';
export async function roleWorkflow(
  workflow: RoleWorkflow,
  request: string,
  target: string | undefined,
  capabilities: {
    role(
      role: 'scout' | 'planner' | 'decomposer' | 'documenter',
      input: string,
    ): Promise<import('../agents/index.js').RoleResult>;
    commit(files: string[], message: string): Promise<void>;
  },
): Promise<void> {
  const role =
    workflow === 'plan'
      ? 'planner'
      : workflow === 'decompose'
        ? 'decomposer'
        : workflow === 'document'
          ? 'documenter'
          : 'scout';
  const result = await capabilities.role(
    role,
    `${request}${target ? `\n输出目标（checkout 内绝对路径）：${target}` : ''}`,
  );
  const files = 'files' in result ? result.files : [];
  if (workflow === 'document')
    await capabilities.commit(files, `文档：${result.summary}`);
}

export type DeliveryWorkflow = 'build';
export type Workflow = 'quality' | RoleWorkflow | DeliveryWorkflow;
export type Acceptance = 'unknown' | 'passed' | 'failed';
export interface DeliveryCapabilities {
  enteredRound: number;
  reviewBase(): Promise<string>;
  role<R extends RoleResult['role']>(
    role: R,
    input: string,
    round: number,
  ): Promise<Extract<RoleResult, { role: R }>>;
  checks(round: number): Promise<QualityResult>;
  commit(
    key: string,
    files: string[],
    message: string,
    round: number,
  ): Promise<void>;
  acceptance(value: 'passed' | 'failed', round: number): Promise<void>;
}
/** 两个交付入口共用业务循环；每次回调完成表示该阶段事实已保存。 */
export async function delivery(
  workflow: DeliveryWorkflow,
  request: string,
  maxRepairRounds: number,
  capabilities: DeliveryCapabilities,
): Promise<void> {
  const planning: Extract<RoleResult, { role: 'planner' }> | null = null;
  const reviewBase = await capabilities.reviewBase();
  const specification = planning?.issue ?? null;
  const files = new Set<string>();
  let feedback: unknown = null;
  for (
    let round = 0;
    round <= Math.max(maxRepairRounds, capabilities.enteredRound);
    round++
  ) {
    const context = {
      request,
      specification,
      planning,
      reviewBase,
      round,
      feedback,
    };
    const implementation = await capabilities.role(
      'builder',
      `读取规格与当前工作区，完成${round === 0 ? '初次实现' : '修复'}。files 列出本轮所有涉及的新增、修改和删除文件。\n${JSON.stringify(context)}`,
      round,
    );
    for (const path of implementation.files) files.add(path);
    const checks = await capabilities.checks(round);
    let review: Extract<RoleResult, { role: 'reviewer' }> | null = null;
    if (checks.passed) {
      await capabilities.commit(
        'implementation-commit',
        [...files],
        implementation.commitMessage,
        round,
      );
      review = await capabilities.role(
        'reviewer',
        `依据输入指令及 GitHub issue、已提交的累计差异与整组检查结果审查。固定比较命令：git diff ${reviewBase}...HEAD。使用两个独立子 agent 分别审查 Standards 和 Spec。\n${JSON.stringify({ ...context, implementation, files: [...files], checks })}`,
        round,
      );
    }
    if (checks.passed && review?.approved) {
      await capabilities.acceptance('passed', round);
      const documentation = await capabilities.role(
        'documenter',
        `实现已通过验收。读取规格及实际改动，更新相关项目文档。\n${JSON.stringify({ request, specification, implementation, files: [...files], checks, review })}`,
        round,
      );
      await capabilities.commit(
        'document-commit',
        documentation.files,
        `文档：${documentation.summary}`,
        round,
      );
      return;
    }
    feedback = { implementation, checks, review };
    if (round >= maxRepairRounds && round >= capabilities.enteredRound) {
      await capabilities.acceptance('failed', round);
      return;
    }
  }
}
