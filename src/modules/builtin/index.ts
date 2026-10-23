import { compilePassWhen } from '../settings/index.js';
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
  execute: (
    command: CheckCommand,
    ordinal: number,
  ) => Promise<CommandResult & { stdout?: string; stderr?: string }>,
  partial: QualityResult,
): Promise<QualityResult> {
  const outcomes: boolean[] = [];
  for (const [ordinal, command] of commands.entries()) {
    const {
      stdout = '',
      stderr = '',
      ...result
    } = await execute(command, ordinal);
    partial.checks.push({ name: command.name, result });
    if (result.status !== 'exited' || result.cleanupErrors.length)
      throw new Error(
        `检查 ${command.name} 技术中断：${result.error ?? result.cleanupErrors.join('；')}`,
      );
    if (command.passWhen === undefined) outcomes.push(result.exitCode === 0);
    else {
      try {
        const value: unknown = compilePassWhen(
          command.passWhen,
        ).runInNewContext(
          { input: JSON.stringify({ result, stdout, stderr }) },
          {
            timeout: 1000,
            microtaskMode: 'afterEvaluate',
            contextCodeGeneration: { strings: false, wasm: false },
          },
        );
        if (typeof value !== 'boolean')
          throw new Error('表达式必须返回 boolean');
        outcomes.push(value);
      } catch (cause) {
        throw new Error(`检查 ${command.name} 的 passWhen 求值失败`, { cause });
      }
    }
  }
  partial.passed = outcomes.every(Boolean);
  return partial;
}
export type { CheckCommand } from '../settings/index.js';

export type RoleWorkflow = 'scout' | 'plan' | 'decompose' | 'plan-decompose';
export async function roleWorkflow(
  workflow: RoleWorkflow,
  request: string,
  capabilities: {
    role<R extends 'scout' | 'planner' | 'decomposer'>(
      role: R,
      input: string,
    ): Promise<Extract<RoleResult, { role: R }>>;
  },
): Promise<void> {
  if (workflow === 'plan-decompose') {
    const planning = await capabilities.role('planner', request);
    await capabilities.role(
      'decomposer',
      `拆分规格 issue ${planning.issue.url}，在该仓库发布全部任务 issues，添加 ready-for-agent 标签，建立父子和原生阻塞关系。`,
    );
    return;
  }
  const role =
    workflow === 'plan'
      ? 'planner'
      : workflow === 'decompose'
        ? 'decomposer'
        : 'scout';
  await capabilities.role(role, request);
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
      return;
    }
    feedback = { implementation, checks, review };
    if (round >= maxRepairRounds && round >= capabilities.enteredRound) {
      await capabilities.acceptance('failed', round);
      return;
    }
  }
}
