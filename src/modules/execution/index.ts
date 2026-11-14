import { randomUUID } from 'node:crypto';
import {
  savedRequest,
  savedAgent,
  savedQuality,
  savedCommit,
  savedAcceptance,
  savedReviewBase,
} from './saved.js';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, relative, isAbsolute } from 'node:path';
import { loadConfiguration, InputError } from '../settings/index.js';
import { acquireCheckout } from '../locking/index.js';
import {
  openHistory,
  openRunCompletionStore,
  errorDetails,
} from '../history/index.js';
import type { History } from '../history/index.js';
import {
  createCommandScope,
  commitFiles,
  readHead,
  readChanges,
  resolveReviewBase,
  isCommitAncestor,
} from '../commands/index.js';
import {
  isWorkflow,
  quality,
  roleWorkflow,
  delivery,
} from '../builtin/index.js';
import type { QualityResult, Workflow, Acceptance } from '../builtin/index.js';

import { agentPath, callAgent, safePath } from '../agents/index.js';
import type { AgentRecord, RoleResult } from '../agents/index.js';
import type {
  CommandInput,
  CommandInteraction,
  CommitResult,
} from '../commands/index.js';

interface AgentWorkflowResult {
  agents: { round: number; record: AgentRecord }[];
}
interface DeliveryResult extends AgentWorkflowResult {
  reviewBase: string | null;
  acceptance: Acceptance;
  checks: { round: number; result: QualityResult }[];
  commits: { key: string; round: number; result: CommitResult }[];
}
interface RoleWorkflowResult {
  agent: AgentRecord | null;
}
export interface ExecutionSummary {
  runId: string;
  checkout: string;
  workflow: Workflow;
  status: 'completed' | 'interrupted';
  acceptance: Acceptance;
  result: RoleWorkflowResult | AgentWorkflowResult | DeliveryResult;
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
    dataRoot: options.dataRoot,
    signal: options.signal,
    progress: options.progress,
    ...savedRequest(run.workflow, run.request),
    directory: run.checkout,
    resumeRunId: run.id,
  });
}
export function executeWorkflow(
  options: ExecutionOptions & {
    workflow: Workflow;
    request?: string;
    issue?: string;
    reviewBase?: string;
  },
): Promise<ExecutionSummary> {
  return execute(options);
}
async function execute(
  options: ExecutionOptions & {
    workflow: Workflow;
    resumeRunId?: string;
    request?: string;
    issue?: string;
    reviewBase?: string;
  },
): Promise<ExecutionSummary> {
  if (!isWorkflow(options.workflow)) throw new InputError('工作流不受支持');
  if (process.platform !== 'darwin' && process.platform !== 'linux')
    throw new InputError('当前支持 macOS 和 Linux');
  let checkout: string;
  try {
    checkout = realpathSync(resolve(options.directory));
  } catch (cause) {
    throw new InputError(`checkout 不可用：${options.directory}`, { cause });
  }
  if (options.reviewBase !== undefined && options.workflow !== 'build')
    throw new InputError('只有 build 接受 --review-base 审查基准');
  const reference = options.issue;
  if (
    reference !== undefined &&
    (!reference.trim() || options.workflow !== 'build')
  )
    throw new InputError('只有 build 接受非空的 --issue 需求引用');
  const issue =
    reference &&
    (/^https?:\/\//i.test(reference)
      ? reference
      : resolve(checkout, reference));
  if (!issue && !options.request?.trim()) throw new InputError('请求不能为空');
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
      options.workflow === 'build'
        ? {
            acceptance: 'unknown',
            reviewBase: null,
            agents: [],
            checks: [],
            commits: [],
          }
        : options.workflow === 'plan-decompose'
          ? { agents: [] }
          : { agent: null },
    error: null,
    cleanupErrors: [],
    logs: join(options.dataRoot, 'runs', runId),
    resume: null,
    usage: null,
  };
  let startupFailure: { cause: unknown } | undefined;
  const observed: QualityResult['checks'] = [];
  let reviewBase = options.reviewBase;
  let started = false;
  let stage: ReturnType<History['beginStage']> | undefined;
  let stageFinished = false;
  let stageResult: unknown = null;
  let checking = false;
  try {
    if (!options.resumeRunId && options.workflow === 'build') {
      const temporary = mkdtempSync(join(tmpdir(), 'sofa-preflight-'));
      try {
        let ordinal = 0;
        const preflight = async (input: CommandInput) => {
          const prefix = join(temporary, String(++ordinal));
          const stdout = `${prefix}.stdout`;
          const result = await scope.execute(input, {
            stdout,
            stderr: `${prefix}.stderr`,
          });
          return { result, stdout };
        };
        const paths = await readChanges(checkout, preflight);
        if (paths.length) throw new InputError('工作区不不干净');
        const head = await readHead(checkout, preflight);
        if (reviewBase === undefined) reviewBase = head;
        else {
          const result = await resolveReviewBase(
            checkout,
            reviewBase,
            head,
            preflight,
          );
          options.signal.throwIfAborted();
          if ('error' in result)
            throw new InputError(`审查基准无效：${result.error}`);
          reviewBase = result.sha;
        }
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    }
    history = openHistory(join(options.dataRoot, 'sofa.db'));
    // 锁内重新读取，避免另一次恢复已完成后仍使用准入前的快照。
    const prior = options.resumeRunId ? history.detail(runId) : null;
    if (options.resumeRunId && !prior)
      throw new InputError(`运行不存在：${runId}`);
    const resumeMode = prior ? history.resumeMode(runId) : null;
    if (prior && !resumeMode)
      throw new InputError('运行已结束或修复额度耗尽，请从当前文件创建新 run');
    if (prior) {
      summary.acceptance = prior.acceptance;
      if ('acceptance' in summary.result)
        summary.result.acceptance = prior.acceptance;
    }
    const configuration = loadConfiguration(checkout);
    options.signal.throwIfAborted();
    if (prior) history.resume({ runId, executionId, config: configuration });
    else
      history.start({
        runId,
        executionId,
        checkout,
        project: configuration.project,
        workflow: options.workflow,
        request: {
          version: 2,
          text: options.request ?? null,
          ...(issue ? { issue } : {}),
          ...(reviewBase === undefined ? {} : { reviewBase }),
        },
        specification: null,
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
      return { result, stdout, stderr };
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
      if ('commits' in summary.result)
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
                const completed = await command(input);
                return {
                  ...completed.result,
                  ...(input.passWhen === undefined ||
                  completed.result.status !== 'exited'
                    ? {}
                    : {
                        stdout: readFileSync(completed.stdout, 'utf8'),
                        stderr: readFileSync(completed.stderr, 'utf8'),
                      }),
                };
              },
              result,
            );
          } finally {
            result.checks = observed.map((check, index) => {
              const passed = result.checks[index]?.passed;
              return { ...check, ...(passed === undefined ? {} : { passed }) };
            });
            checking = false;
          }
        },
        savedQuality,
        round,
      );
      Object.assign(result, completed);
      const evidence = records.qualityEvidence(runId, round);
      result.evidence = evidence;
      options.progress(`检查结果：${result.passed ? '通过' : '未通过'}`);
      return {
        ...result,
        evidence: agentPath(join(summary.logs, basename(evidence))),
      };
    }
    async function verifyReviewHead(expected: string): Promise<void> {
      const head = await readHead(checkout, command);
      if (head !== expected)
        throw new Error(`待审提交 ${expected} 与当前 HEAD ${head} 不一致`);
    }
    let builderThreadId: string | null = null;
    async function role<R extends RoleResult['role']>(
      role: R,
      input: string,
      round: number,
      reviewHead?: string,
    ): Promise<Extract<RoleResult, { role: R }>> {
      let entry: { round: number; record: AgentRecord } | undefined;
      function observe(record: AgentRecord) {
        stageResult = record;
        if (stage && !stageFinished)
          records.recordAttempt(stage.attemptId, record);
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
          if (reviewHead) {
            await verifyReviewHead(reviewHead);
            if (
              reviewBase &&
              !(await isCommitAncestor(
                checkout,
                reviewBase,
                reviewHead,
                command,
              ))
            )
              throw new Error(
                `待审提交 ${reviewHead} 脱离审查基准 ${reviewBase}`,
              );
          }
          const directory = join(
            summary.logs,
            `${role}-${round}-${stage.attemptId}`,
          );
          mkdirSync(directory, { mode: 0o700 });
          const previous = saved
            .find((item) => item.key === role && item.round === round)
            ?.attempts.at(-1);
          const request = previous
            ? `${input}\n技术恢复：前次尝试中断，请从当前文件继续完成任务。${role === 'builder' && round > 0 ? `原始任务：${options.request ?? ''}。` : ''}如需诊断前次中断，查看日志目录：${agentPath(summary.logs)}`
            : input;
          const reuseBuilder = role === 'builder' && round > 0 && !previous;
          if (reuseBuilder && !builderThreadId)
            throw new Error('上一轮 builder 缺少会话 ID，无法继续修复');
          const record = await callAgent({
            checkout,
            dataRoot: options.dataRoot,
            role,
            request,
            ...(reuseBuilder && builderThreadId
              ? { resumeThreadId: builderThreadId }
              : {}),
            settings: configuration.roles[role] ?? configuration.defaults,
            protectedPaths: configuration.protectedPaths,
            directory,
            execute: command,
            record: observe,
            activity: (event) => {
              if (!stage) throw new Error('事件缺少阶段尝试');
              records.recordEvent(stage.attemptId, event);
            },
          });
          if (record.error || !record.result)
            throw new Error(record.error ?? '角色没有完整结果');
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
      if (result.role === 'builder') builderThreadId = record.threadId;
      if (result.role === 'reviewer')
        options.progress(`审查结果：${result.approved ? '批准' : '拒绝'}`);
      return result as Extract<RoleResult, { role: R }>;
    }
    async function commit(key: string, message: string, round: number) {
      function observe(result: CommitResult) {
        stageResult = result;
        if ('commits' in summary.result) {
          const entry = summary.result.commits.find(
            (entry) => entry.key === key && entry.round === round,
          );
          if (entry) entry.result = result;
          else summary.result.commits.push({ key, round, result });
        }
      }
      const result = await runStage(
        key,
        async () => {
          const previous = saved.find(
            (item) => item.key === key && item.round === round,
          );
          // 中断前已记录候选版本时，保留该版本和本轮提交身份。
          if (previous?.status === 'interrupted' && previous.result != null) {
            const recorded = savedCommit(previous.result);
            const head =
              recorded.status === 'committed' ? recorded.commit : recorded.head;
            if (head) {
              observe(recorded);
              await verifyReviewHead(head);
              return recorded;
            }
          }
          return commitFiles(
            checkout,
            message,
            command,
            (paths) => {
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
            },
            observe,
          );
        },
        savedCommit,
        round,
      );
      observe(result);
      return result;
    }
    if (options.workflow === 'build') {
      // 验收已落盘的恢复固定使用已有轮次，当前配置不能重开业务修复。
      await delivery(
        { text: options.request ?? '', issue },
        resumeMode === 'finalize'
          ? Math.max(0, ...saved.map((item) => item.round))
          : configuration.maxRepairRounds,
        {
          enteredRound: Math.max(0, ...saved.map((item) => item.round)),
          async reviewBase() {
            const result = await runStage(
              'review-base',
              async () => ({
                sha: reviewBase ?? (await readHead(checkout, command)),
              }),
              savedReviewBase,
            );
            if ('reviewBase' in summary.result)
              summary.result.reviewBase = result.sha;
            return result.sha;
          },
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
      await roleWorkflow(options.workflow, options.request ?? '', {
        role: (name, input) => role(name, input, 0),
      });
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
    if (
      started &&
      options.workflow === 'build' &&
      summary.status === 'completed'
    ) {
      try {
        openRunCompletionStore(options.dataRoot, runId).complete(executionId);
      } catch (cause) {
        summary.status = 'interrupted';
        summary.cleanupErrors.push(
          `保存成功收尾记录失败：${errorDetails(cause)}`,
        );
      }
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
    summary.resume =
      options.workflow === 'build'
        ? `sofa resume ${runId}（仅重试收尾，不增加业务修复轮次）`
        : '修复额度已耗尽，请从当前文件创建新 run';
  return summary;
}
