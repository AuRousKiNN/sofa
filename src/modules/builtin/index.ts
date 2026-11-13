import { compilePassWhen } from '../settings/index.js';
import type { RoleResult } from '../agents/index.js';
import type { CheckCommand } from '../settings/index.js';
import type {
  CommandResult,
  CommandInput,
  CommitResult,
} from '../commands/index.js';
export interface QualityResult {
  evidence?: string;
  passed: boolean | null;
  checks: {
    name: string;
    passed?: boolean;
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
    const check: QualityResult['checks'][number] = {
      name: command.name,
      result,
    };
    partial.checks.push(check);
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
    check.passed = outcomes.at(-1) ?? false;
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

function checkRepairInput(result: QualityResult): string {
  let failed = result.checks.filter(
    (check) => !(check.passed ?? check.result.exitCode === 0),
  );
  // 旧记录没有逐项通过判断；整组失败但退出码均为零时保留日志以核对自定义条件。
  if (!failed.length) failed = result.checks;
  return [
    '请修复以下未通过的质量检查。按需读取日志定位问题。',
    ...failed.map((check) =>
      [
        `- ${check.name}：退出码 ${check.result.exitCode ?? '未知'}。`,
        check.command?.cwd ? `  工作目录：${check.command.cwd}` : '',
        check.stdout ? `  标准输出日志：${check.stdout}` : '',
        check.stderr ? `  标准错误日志：${check.stderr}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    ),
  ].join('\n');
}

function checkReviewInput(result: QualityResult): string {
  if (!result.evidence) throw new Error('质量检查缺少证据文件引用');
  return `本轮 quality 记录：${result.evidence}`;
}

export type DeliveryWorkflow = 'build';
export type Workflow = RoleWorkflow | DeliveryWorkflow;

export function isWorkflow(value: string): value is Workflow {
  switch (value) {
    case 'scout':
    case 'plan':
    case 'decompose':
    case 'plan-decompose':
    case 'build':
      return true;
    default:
      return false;
  }
}
export type Acceptance = 'unknown' | 'passed' | 'failed';
export interface DeliveryCapabilities {
  enteredRound: number;
  reviewBase(): Promise<string>;
  role<R extends RoleResult['role']>(
    role: R,
    input: string,
    round: number,
    reviewHead?: string,
  ): Promise<Extract<RoleResult, { role: R }>>;
  checks(round: number): Promise<QualityResult>;
  commit(key: string, message: string, round: number): Promise<CommitResult>;
  acceptance(value: 'passed' | 'failed', round: number): Promise<void>;
}
/** 交付业务循环；每次回调完成表示该阶段事实已保存。 */
export async function delivery(
  request: { text: string; issue: string | undefined },
  maxRepairRounds: number,
  capabilities: DeliveryCapabilities,
): Promise<void> {
  const reviewBase = await capabilities.reviewBase();
  const issue = request.issue;
  const task = issue
    ? [
        `显式需求引用：${issue}`,
        ...(request.text.trim() ? [`附加实施约束：\n${request.text}`] : []),
      ].join('\n')
    : request.text;
  let feedback: {
    checks: QualityResult;
    review: Extract<RoleResult, { role: 'reviewer' }> | null;
  } | null = null;
  for (
    let round = 0;
    round <= Math.max(maxRepairRounds, capabilities.enteredRound);
    round++
  ) {
    const input: string = feedback
      ? feedback.review
        ? `请根据以下 Standards 和 Spec 两个维度的审查报告修复问题。\n\n## Standards\n\n${feedback.review.standards.report}\n\n## Spec\n\n${feedback.review.spec.report}`
        : checkRepairInput(feedback.checks)
      : '读取需求与当前工作区，完成初次实现。';
    const implementation = await capabilities.role(
      'builder',
      feedback && !issue ? input : `${input}\n\n任务：\n${task}`,
      round,
    );
    const checks = await capabilities.checks(round);
    let review: Extract<RoleResult, { role: 'reviewer' }> | null = null;
    if (checks.passed) {
      const commit = await capabilities.commit(
        'implementation-commit',
        implementation.commitMessage,
        round,
      );
      // 旧运行的已完成提交阶段可能没有保存待审 SHA。
      const reviewHead =
        (commit.status === 'committed' ? commit.commit : commit.head) ??
        undefined;
      const target = reviewHead ?? 'HEAD';
      review = await capabilities.role(
        'reviewer',
        [
          '按 code-review 方法分别审查 Standards 和 Spec。',
          `固定审查基准：${reviewBase}`,
          `本轮待审版本：${target}`,
          `差异命令：git diff ${reviewBase}...${target}`,
          `提交列表命令：git log ${reviewBase}..${target} --oneline`,
          ...(commit.status === 'committed' && commit.commit
            ? [
                `本轮新提交的文件清单：git show --format= --name-status ${commit.commit}`,
              ]
            : []),
          `需求来源：\n${task}\n`,
          checkReviewInput(checks),
        ].join('\n'),
        round,
        reviewHead,
      );
    }
    if (checks.passed && review?.approved) {
      await capabilities.acceptance('passed', round);
      return;
    }
    feedback = { checks, review };
    if (round >= maxRepairRounds && round >= capabilities.enteredRound) {
      await capabilities.acceptance('failed', round);
      return;
    }
  }
}
