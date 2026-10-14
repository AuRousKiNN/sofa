import { randomUUID } from 'node:crypto';
import {
  savedRequest,
  savedAgent,
  savedQuality,
  savedCommit,
  savedAcceptance,
} from './saved.js';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { loadConfiguration, InputError } from '../settings/index.js';
import { acquireCheckout } from '../locking/index.js';
import { openHistory, errorDetails } from '../history/index.js';
import type { History } from '../history/index.js';
import { createCommandScope, commitFiles } from '../commands/index.js';
import { quality, roleWorkflow, delivery } from '../builtin/index.js';
import type { QualityResult, Workflow, Acceptance } from '../builtin/index.js';

import { callAgent, safePath } from '../agents/index.js';
import type { AgentRecord, RoleResult } from '../agents/index.js';
import type {
  CommandInput,
  CommandInteraction,
  CommitResult,
} from '../commands/index.js';

interface DeliveryResult {
  acceptance: Acceptance;
  agents: { round: number; record: AgentRecord }[];
  checks: { round: number; result: QualityResult }[];
  commits: { key: string; round: number; result: CommitResult }[];
}
interface RoleWorkflowResult {
  agent: AgentRecord | null;
  commit: CommitResult | null;
}
export interface ExecutionSummary {
  runId: string;
  checkout: string;
  workflow: Workflow;
  status: 'completed' | 'interrupted';
  acceptance: Acceptance;
  result: QualityResult | RoleWorkflowResult | DeliveryResult;
  error: string | null;
  cleanupErrors: string[];
  logs: string;
  resume: string | null;
  usage: unknown;
}
/** 此范围拥有锁、数据库和全部命令；完成有限收尾后保存结果，finally 释放资源。 */
export interface ExecutionOptions {
  directory: string;
  dataRoot: string;
  signal: AbortSignal;
  progress(message: string): void;
}
export function executeQuality(
  options: ExecutionOptions,
): Promise<ExecutionSummary> {
  return executeWorkflow({ ...options, workflow: 'quality' });
}
export async function resumeWorkflow(
  options: Omit<ExecutionOptions, 'directory'> & { runId: string },
): Promise<ExecutionSummary> {
  const history = openHistory(join(options.dataRoot, 'sofa.db'));
  let run;
  try {
    run = history.detail(options.runId);
  } finally {
    history.close();
  }
  if (!run) throw new InputError(`运行不存在：${options.runId}`);
  return execute({
    ...options,
    ...savedRequest(run.workflow, run.request),
    directory: run.checkout,
    resumeRunId: run.id,
  });
}
export function executeWorkflow(
  options: ExecutionOptions & {
    workflow: Workflow;
    request?: string;
    target?: string;
  },
): Promise<ExecutionSummary> {
  return execute(options);
}
async function execute(
  options: ExecutionOptions & {
    workflow: Workflow;
    resumeRunId?: string;
    request?: string;
    target?: string;
  },
): Promise<ExecutionSummary> {
  if (process.platform !== 'darwin' && process.platform !== 'linux')
    throw new InputError('当前支持 macOS 和 Linux');
  let checkout: string;
  try {
    checkout = realpathSync(resolve(options.directory));
  } catch (cause) {
    throw new InputError(`checkout 不可用：${options.directory}`, { cause });
  }
  if (options.resumeRunId && checkout !== options.directory)
    throw new InputError('原 checkout 路径已改变，请创建新 run');
  const release = acquireCheckout(checkout, options.dataRoot);
  let history: History | undefined;
  const scope = createCommandScope(options.signal);
  const runId = options.resumeRunId ?? randomUUID(),
    executionId = randomUUID();
  const summary: ExecutionSummary = {
    runId,
    checkout,
    workflow: options.workflow,
    status: 'interrupted',
    acceptance: 'unknown',
    result:
      options.workflow === 'quality'
        ? { passed: null, checks: [] }
        : options.workflow === 'build'
          ? { acceptance: 'unknown', agents: [], checks: [], commits: [] }
          : { agent: null, commit: null },
    error: null,
    cleanupErrors: [],
    logs: join(options.dataRoot, 'runs', runId),
    resume: null,
    usage: null,
  };
  let startupFailure: { cause: unknown } | undefined;
  const observed: QualityResult['checks'] = [];
  let started = false;
  let stage: ReturnType<History['beginStage']> | undefined;
  let stageFinished = false;
  let stageResult: unknown = null;
  let checking = false;
  try {
    history = openHistory(join(options.dataRoot, 'sofa.db'));
    // 锁内重新读取，避免另一次恢复已完成后仍使用准入前的快照。
    const prior = options.resumeRunId ? history.detail(runId) : null;
    if (options.resumeRunId && !prior)
      throw new InputError(`运行不存在：${runId}`);
    if (
      prior &&
      (prior.status === 'completed' || prior.acceptance === 'failed')
    )
      throw new InputError('运行已结束或修复额度耗尽，请从当前文件创建新 run');
    if (prior) {
      summary.acceptance = prior.acceptance;
      if ('acceptance' in summary.result)
        summary.result.acceptance = prior.acceptance;
    }
    const configuration = loadConfiguration(checkout);
    if (
      options.workflow !== 'quality' &&
      options.workflow !== 'build' &&
      !options.request?.trim()
    )
      throw new InputError('请求不能为空');
    let target: string | undefined;
    if (
      options.workflow === 'plan' ||
      options.workflow === 'document' ||
      options.workflow === 'build'
    ) {
      if (!options.target) throw new InputError('需要 --target');
      try {
        target = safePath(checkout, options.target);
      } catch (cause) {
        throw new InputError(String(cause));
      }
      if (relative(checkout, target).split('/').includes('.git'))
        throw new InputError('输出目标不能是 Git 元数据');
      if (options.workflow !== 'document' && !target.endsWith('.md'))
        throw new InputError('规格目标必须是 .md 文件');
      if (
        options.workflow !== 'build' &&
        !prior?.stages.some(
          (item) =>
            item.key ===
              (options.workflow === 'document' ? 'documenter' : 'planner') &&
            item.status === 'completed',
        ) &&
        configuration.protectedPaths.some(
          (path) =>
            target === path ||
            target?.startsWith(`${path}/`) ||
            path.startsWith(`${target}/`),
        )
      )
        throw new InputError('输出目标与保护清单冲突');
    }
    if (options.workflow === 'build') {
      try {
        if (!target || !statSync(target).isFile())
          throw new Error('需要普通文件');
      } catch (cause) {
        throw new InputError('build 规格文件不可用', { cause });
      }
    }
    options.signal.throwIfAborted();
    if (prior) history.resume({ runId, executionId, config: configuration });
    else
      history.start({
        runId,
        executionId,
        checkout,
        workflow: options.workflow,
        request: {
          text: options.request ?? null,
          target: target ?? null,
        },
        specification:
          options.workflow === 'build' ||
          options.workflow === 'plan'
            ? (target ?? null)
            : null,
        config: configuration,
      });
    started = true;
    mkdirSync(summary.logs, { recursive: true, mode: 0o700 });
    options.progress(`运行 ${runId}：${checkout}`);
    const records = history;
    const saved = prior?.stages ?? [];
    if (prior) {
      const completed = saved.filter((item) => item.status === 'completed');
      options.progress(
        `恢复使用当前配置与提示词；复用已完成阶段：${completed.map((item) => `${item.key}/${item.round}`).join('、') || '无'}`,
      );
      const pending = saved.filter((item) => item.status !== 'completed');
      options.progress(
        `继续位置：${pending.map((item) => `${item.key}/${item.round}`).join('、') || '按已保存业务结果推进下一阶段'}`,
      );
    }
    let ordinal = 0;
    async function command(
      input: CommandInput,
      interaction?: CommandInteraction,
    ) {
      options.signal.throwIfAborted();
      if (!stage) throw new Error('命令缺少阶段');
      const id = randomUUID(),
        stdout = join(summary.logs, `${id}.stdout.log`),
        stderr = join(summary.logs, `${id}.stderr.log`);
      records.startCommand({
        id,
        attemptId: stage.attemptId,
        ordinal: ordinal++,
        name:
          configuration.quality.find((check) => check === input)?.name ??
          input.command,
        command: input.command,
        args: input.args,
        cwd: input.cwd,
        stdout,
        stderr,
      });
      const result = await scope.execute(
        input,
        { stdout, stderr },
        interaction,
      );
      if (checking) {
        const name =
          configuration.quality.find((check) => check === input)?.name ??
          input.command;
        observed.push({ name, result, command: input, stdout, stderr });
      }
      records.finishCommand(id, result);
      return { result, stdout };
    }
    async function runStage<T>(
      key: string,
      body: () => Promise<T>,
      read: (value: unknown) => T,
      round = 0,
      acceptance?: 'passed' | 'failed',
    ): Promise<T> {
      options.signal.throwIfAborted();
      stage = undefined;
      stageFinished = false;
      stageResult = null;
      const previous = saved.find(
        (item) => item.key === key && item.round === round,
      );
      if (previous?.status === 'completed') {
        const result = read(previous.result);
        options.progress(`复用阶段 ${key}（业务轮次 ${round}）`);
        if (acceptance) summary.acceptance = acceptance;
        return result;
      }
      stage = records.beginStage(runId, executionId, key, round);
      ordinal = 0;
      options.progress(
        `阶段 ${key}（业务轮次 ${round}，尝试 ${stage.attempt}）`,
      );
      const result = await body();
      stageResult = result;
      options.signal.throwIfAborted();
      records.finishStage(stage, { status: 'completed', result }, acceptance);
      if (acceptance) summary.acceptance = acceptance;
      stageFinished = true;
      return result;
    }
    async function checks(round: number): Promise<QualityResult> {
      const result: QualityResult = { passed: null, checks: [] };
      if (options.workflow === 'quality') summary.result = result;
      else if ('agents' in summary.result)
        summary.result.checks.push({ round, result });
      const completed = await runStage(
        'quality',
        async () => {
          stageResult = result;
          observed.length = 0;
          checking = true;
          try {
            return await quality(
              configuration.quality,
              async (input) => {
                options.progress(`检查 ${input.name}`);
                return (await command(input)).result;
              },
              result,
            );
          } finally {
            result.checks = [...observed];
            checking = false;
          }
        },
        savedQuality,
        round,
      );
      Object.assign(result, completed);
      options.progress(`检查结果：${result.passed ? '通过' : '未通过'}`);
      return result;
    }
    if (options.workflow === 'quality') {
      await checks(0);
    } else {
      function files(output: RoleResult): string[] {
        if (output.role === 'scout' || output.role === 'reviewer') return [];
        const paths = [
          ...new Set(
            output.files.map((path) => {
              if (isAbsolute(path))
                throw new Error('角色结果中的文件必须使用相对路径');
              return safePath(checkout, path);
            }),
          ),
        ];
        if (output.role === 'planner') {
          if (
            safePath(checkout, output.specPath) !== target ||
            !paths.includes(target)
          )
            throw new Error('planner 的 specPath/files 与规格目标不一致');
        }
        for (const path of paths) {
          const local = relative(checkout, path);
          if (!local || local.split('/').includes('.git'))
            throw new Error('不能提交 checkout 根或 Git 元数据');
          if (
            configuration.protectedPaths.some(
              (root) => path === root || path.startsWith(`${root}/`),
            )
          )
            throw new Error(`角色结果包含保护路径：${path}`);
          try {
            if (!statSync(path).isFile())
              throw new Error(`角色输出不是普通文件：${path}`);
          } catch (cause) {
            if (!(
              cause instanceof Error &&
              'code' in cause &&
              cause.code === 'ENOENT' &&
              (output.role === 'documenter' || output.role === 'builder')
            ))
              throw cause;
          }
        }
        return paths.map((path) => relative(checkout, path));
      }
      async function role<R extends RoleResult['role']>(
        role: R,
        input: string,
        round: number,
      ): Promise<Extract<RoleResult, { role: R }>> {
        let entry: { round: number; record: AgentRecord } | undefined;
        function observe(record: AgentRecord) {
          stageResult = record;
          if ('agents' in summary.result) {
            if (entry) entry.record = record;
            else {
              entry = { round, record };
              summary.result.agents.push(entry);
            }
            summary.usage = summary.result.agents.map(({ round, record }) => ({
              role: record.role,
              round,
              usage: record.usage,
            }));
          } else if ('agent' in summary.result) {
            summary.result.agent = record;
            summary.usage = record.usage;
          }
        }
        const record = await runStage(
          role,
          async () => {
            if (!stage) throw new Error('角色缺少阶段尝试');
            const directory = join(
              summary.logs,
              `${role}-${round}-${stage.attemptId}`,
            );
            mkdirSync(directory, { mode: 0o700 });
            const previous = saved
              .find((item) => item.key === role && item.round === round)
              ?.attempts.at(-1);
            const request = previous
              ? `${input}\n技术恢复：从当前文件继续，保持业务轮次 ${round}。前次错误：${previous.error ?? '前次尝试未确认结束'}。`
              : input;
            const record = await callAgent({
              checkout,
              role,
              request,
              settings: configuration.roles[role] ?? configuration.defaults,
              protectedPaths: configuration.protectedPaths,
              directory,
              execute: command,
              record: observe,
            });
            if (record.error || !record.result)
              throw new Error(record.error ?? '角色没有完整结果');
            const selected = files(record.result);
            if ('files' in record.result) record.result.files = selected;
            return record;
          },
          (value) => savedAgent(value, role),
          round,
        );
        observe(record);
        // 新调用与保存结果均已按请求的 role 校验。
        const result = record.result;
        if (!result || result.role !== role)
          throw new Error('角色阶段结果缺失或不匹配');
        if (result.role === 'reviewer')
          options.progress(`审查结果：${result.approved ? '批准' : '拒绝'}`);
        return result as Extract<RoleResult, { role: R }>;
      }
      async function commit(
        key: string,
        paths: string[],
        message: string,
        round: number,
      ) {
        function observe(result: CommitResult) {
          stageResult = result;
          if ('commits' in summary.result) {
            const entry = summary.result.commits.find(
              (entry) => entry.key === key && entry.round === round,
            );
            if (entry) entry.result = result;
            else summary.result.commits.push({ key, round, result });
          } else if ('commit' in summary.result) summary.result.commit = result;
        }
        const result = await runStage(
          key,
          () => {
            // 复用角色输出不重新检查文件存在性；仅执行新提交时按当前保护配置校验路径。
            for (const path of paths) {
              const absolute = safePath(checkout, path);
              const local = relative(checkout, absolute);
              if (
                isAbsolute(path) ||
                !local ||
                local.split('/').includes('.git') ||
                configuration.protectedPaths.some(
                  (root) =>
                    absolute === root || absolute.startsWith(`${root}/`),
                )
              )
                throw new Error(`提交路径无效或受保护：${path}`);
              try {
                if (!statSync(absolute).isFile())
                  throw new Error(`提交路径不再是普通文件：${path}`);
              } catch (cause) {
                if (!(
                  cause instanceof Error &&
                  'code' in cause &&
                  cause.code === 'ENOENT'
                ))
                  throw cause;
              }
            }
            return commitFiles(checkout, paths, message, command, observe);
          },
          savedCommit,
          round,
        );
        observe(result);
      }
      if (options.workflow === 'build') {
        if (!target) throw new Error('缺少规格路径');
        await delivery(
          options.workflow,
          options.request ?? '',
          target,
          configuration.maxRepairRounds,
          {
            enteredRound: Math.max(0, ...saved.map((item) => item.round)),
            role,
            checks,
            commit,
            async acceptance(value, round) {
              await runStage(
                'acceptance',
                () => Promise.resolve({ acceptance: value }),
                (result) => {
                  const saved = savedAcceptance(result);
                  if (saved.acceptance !== value)
                    throw new Error('保存的验收结果与上游阶段不一致');
                  return saved;
                },
                round,
                value,
              );
              if ('acceptance' in summary.result)
                summary.result.acceptance = value;
              options.progress(
                `实现验收：${value === 'passed' ? '通过' : '未通过，修复额度耗尽'}`,
              );
            },
          },
        );
      } else {
        await roleWorkflow(options.workflow, options.request ?? '', target, {
          role: (name, input) => role(name, input, 0),
          commit: (paths, message) =>
            commit(
              options.workflow === 'plan' ? 'spec-commit' : 'document-commit',
              paths,
              message,
              0,
            ),
        });
      }
    }
    summary.status = 'completed';
  } catch (cause) {
    if (!started) startupFailure = { cause };
    summary.error = errorDetails(cause);
    if (stage && !stageFinished) {
      try {
        history?.finishStage(stage, {
          status: 'interrupted',
          result: stageResult,
          error: summary.error,
        });
      } catch (saveError) {
        summary.cleanupErrors.push(`保存阶段失败：${errorDetails(saveError)}`);
      }
    }
  } finally {
    try {
      summary.cleanupErrors.push(...(await scope.close()));
    } catch (cause) {
      summary.cleanupErrors.push(`命令收尾失败：${errorDetails(cause)}`);
    }
    if (summary.cleanupErrors.length) summary.status = 'interrupted';
    if (summary.status === 'interrupted')
      summary.resume = `sofa resume ${runId}`;
    if (started) {
      try {
        history?.finish({
          runId,
          executionId,
          status: summary.status,
          result: summary.result,
          error: summary.error,
          cleanupErrors: summary.cleanupErrors,
        });
      } catch (cause) {
        summary.status = 'interrupted';
        summary.cleanupErrors.push(`保存运行失败：${errorDetails(cause)}`);
      }
    }
    // 一个释放失败不会阻止其他资源释放。
    try {
      history?.close();
    } catch (cause) {
      summary.status = 'interrupted';
      summary.cleanupErrors.push(`关闭数据库失败：${errorDetails(cause)}`);
    }
    try {
      release();
    } catch (cause) {
      summary.status = 'interrupted';
      summary.cleanupErrors.push(`释放锁失败：${errorDetails(cause)}`);
    }
  }
  if (startupFailure) {
    if (summary.cleanupErrors.length)
      throw new AggregateError(
        [startupFailure.cause, ...summary.cleanupErrors],
        '启动及收尾失败',
        { cause: startupFailure.cause },
      );
    throw startupFailure.cause;
  }
  if (summary.status === 'interrupted' && summary.resume === null)
    summary.resume = `运行结束保存或资源释放失败，请先 sofa show ${runId} 核查；未结束的运行可 sofa resume ${runId}`;
  if (summary.status === 'interrupted' && summary.acceptance === 'failed')
    summary.resume = '修复额度已耗尽，请从当前文件创建新 run';
  return summary;
}
