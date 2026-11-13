import { constants } from 'node:os';
import { validateResult } from '../agents/index.js';
import type { AgentRecord, RoleResult } from '../agents/index.js';
import type { CommandResult, CommitResult } from '../commands/index.js';
import { isWorkflow } from '../builtin/index.js';
import type { QualityResult, Workflow } from '../builtin/index.js';
import { InputError } from '../settings/index.js';

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function strings(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item: unknown) => typeof item === 'string')
  );
}
function nullableText(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}
function nullableInteger(value: unknown): value is number | null {
  return (
    value === null || (typeof value === 'number' && Number.isSafeInteger(value))
  );
}
export function savedRequest(
  workflow: string,
  value: unknown,
): {
  workflow: Workflow;
  request?: string;
  issue?: string;
  reviewBase?: string;
} {
  if (!isWorkflow(workflow))
    throw new InputError(
      `历史工作流不支持恢复：${workflow}。历史记录与日志仍可查询`,
    );
  if (!object(value) || value.version !== 2)
    throw new InputError(
      '旧版运行合同不支持继续；历史记录与日志保留可查，请从当前工作区创建新 run',
    );
  if (!object(value) || !nullableText(value.text))
    throw new InputError('历史请求格式无效');
  if (
    value.issue !== undefined &&
    (workflow !== 'build' ||
      typeof value.issue !== 'string' ||
      !value.issue.trim())
  )
    throw new InputError('历史需求引用格式无效');
  if (value.reviewBase !== undefined && workflow !== 'build')
    throw new InputError('只有 build 支持保存启动时的审查基准');
  const reviewBase =
    value.reviewBase === undefined
      ? undefined
      : savedReviewBase({ sha: value.reviewBase }).sha;
  return {
    ...(reviewBase === undefined ? {} : { reviewBase }),
    ...(value.issue === undefined ? {} : { issue: value.issue }),
    workflow,
    ...(value.text === null ? {} : { request: value.text }),
  };
}
/** 持久化 JSON 先校验完整记录形状；业务结果复用角色自己的校验器。 */
function agentRecord(value: unknown): value is AgentRecord {
  if (!object(value) || !object(value.settings) || !object(value.protection))
    return false;
  const settings = value.settings;
  return (
    typeof value.role === 'string' &&
    ['planner', 'decomposer', 'builder', 'reviewer', 'scout'].includes(
      value.role,
    ) &&
    typeof value.input === 'string' &&
    typeof value.instructions === 'string' &&
    ['model', 'promptFile', 'prompt'].every(
      (key) => settings[key] === undefined || typeof settings[key] === 'string',
    ) &&
    (settings.fast === undefined || typeof settings.fast === 'boolean') &&
    (settings.subagents === undefined ||
      typeof settings.subagents === 'boolean') &&
    (settings.reasoningEffort === undefined ||
      (typeof settings.reasoningEffort === 'string' &&
        ['minimal', 'low', 'medium', 'high', 'xhigh'].includes(
          settings.reasoningEffort,
        ))) &&
    nullableText(value.executable) &&
    nullableText(value.version) &&
    nullableText(value.threadId) &&
    Array.isArray(value.turns) &&
    value.turns.every(
      (turn: unknown) =>
        object(turn) &&
        typeof turn.reply === 'string' &&
        nullableText(turn.validationError),
    ) &&
    value.protection.checked === true &&
    Array.isArray(value.protection.violations) &&
    value.protection.violations.length === 0 &&
    typeof value.snapshot === 'string' &&
    value.error === null &&
    object(value.result) &&
    value.result.role === value.role
  );
}
export function savedAgent(
  value: unknown,
  role: RoleResult['role'],
): AgentRecord {
  if (!agentRecord(value) || value.role !== role)
    throw new InputError(`已完成 ${role} 阶段的记录无效`);
  return { ...value, result: validateResult(role, value.result) };
}
function commandResult(value: unknown): value is CommandResult {
  return (
    object(value) &&
    value.status === 'exited' &&
    nullableInteger(value.pid) &&
    nullableInteger(value.exitCode) &&
    (value.signal === null ||
      (typeof value.signal === 'string' &&
        Object.hasOwn(constants.signals, value.signal))) &&
    nullableText(value.error) &&
    strings(value.cleanupErrors) &&
    value.cleanupErrors.length === 0 &&
    typeof value.outputComplete === 'boolean' &&
    typeof value.exitObserved === 'boolean'
  );
}
export function savedQuality(value: unknown): QualityResult {
  if (
    !object(value) ||
    typeof value.passed !== 'boolean' ||
    !Array.isArray(value.checks) ||
    !value.checks.length
  )
    throw new InputError('已完成检查阶段的记录无效');
  const checks = value.checks.map((check: unknown) => {
    if (
      !object(check) ||
      typeof check.name !== 'string' ||
      !commandResult(check.result) ||
      (check.passed !== undefined && typeof check.passed !== 'boolean')
    )
      throw new InputError('历史检查结果无效');
    let command;
    if (check.command !== undefined) {
      const input = check.command;
      if (
        !object(input) ||
        typeof input.command !== 'string' ||
        !strings(input.args) ||
        typeof input.cwd !== 'string' ||
        (input.timeoutMs !== undefined &&
          (typeof input.timeoutMs !== 'number' ||
            !Number.isSafeInteger(input.timeoutMs) ||
            input.timeoutMs <= 0))
      )
        throw new InputError('历史检查命令无效');
      command = {
        command: input.command,
        args: input.args,
        cwd: input.cwd,
        ...(input.timeoutMs === undefined
          ? {}
          : { timeoutMs: input.timeoutMs }),
      };
    }
    if (
      (check.stdout !== undefined && typeof check.stdout !== 'string') ||
      (check.stderr !== undefined && typeof check.stderr !== 'string')
    )
      throw new InputError('历史检查日志引用无效');
    return {
      name: check.name,
      result: check.result,
      ...(check.passed === undefined ? {} : { passed: check.passed }),
      ...(command === undefined ? {} : { command }),
      ...(check.stdout === undefined ? {} : { stdout: check.stdout }),
      ...(check.stderr === undefined ? {} : { stderr: check.stderr }),
    };
  });
  if (
    value.passed !==
    checks.every((check) => check.passed ?? check.result.exitCode === 0)
  )
    throw new InputError('历史检查判断与命令结果不一致');
  return { passed: value.passed, checks };
}
export function savedCommit(value: unknown): CommitResult {
  if (object(value) && strings(value.files)) {
    if (value.status === 'unchanged')
      return {
        status: 'unchanged',
        files: value.files,
        ...(value.head === undefined
          ? {}
          : { head: savedReviewBase({ sha: value.head }).sha }),
      };
    if (value.status === 'committed' && nullableText(value.commit))
      return {
        status: 'committed',
        files: value.files,
        commit:
          value.commit === null
            ? null
            : savedReviewBase({ sha: value.commit }).sha,
      };
  }
  throw new InputError('已完成提交阶段的记录无效');
}
export function savedAcceptance(value: unknown): {
  acceptance: 'passed' | 'failed';
} {
  if (
    !object(value) ||
    (value.acceptance !== 'passed' && value.acceptance !== 'failed')
  )
    throw new InputError('已完成验收阶段的记录无效');
  return { acceptance: value.acceptance };
}

export function savedReviewBase(value: unknown): { sha: string } {
  if (
    !object(value) ||
    typeof value.sha !== 'string' ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value.sha)
  )
    throw new InputError('已保存审查基准无效');
  return { sha: value.sha };
}
