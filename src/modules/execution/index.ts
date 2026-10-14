import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { loadConfiguration, InputError } from '../settings/index.js';
import { acquireCheckout } from '../locking/index.js';
import { openHistory, errorDetails } from '../history/index.js';
import type { History } from '../history/index.js';
import { createCommandScope, commitFiles } from '../commands/index.js';
import { quality, roleWorkflow } from '../builtin/index.js';
import type { QualityResult, RoleWorkflow } from '../builtin/index.js';

import { callAgent, safePath } from '../agents/index.js';
import type { AgentRecord, RoleResult } from '../agents/index.js';
import type {
  CommandInput,
  CommandInteraction,
  CommitResult,
} from '../commands/index.js';

interface RoleWorkflowResult {
  agent: AgentRecord | null;
  commit: CommitResult | null;
}
export interface ExecutionSummary {
  runId: string;
  checkout: string;
  workflow: 'quality' | RoleWorkflow;
  status: 'completed' | 'interrupted';
  result: QualityResult | RoleWorkflowResult;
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
export async function executeWorkflow(
  options: ExecutionOptions & {
    workflow: 'quality' | RoleWorkflow;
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
  const release = acquireCheckout(checkout, options.dataRoot);
  let history: History | undefined;
  const scope = createCommandScope(options.signal);
  const runId = randomUUID(),
    executionId = randomUUID();
  const summary: ExecutionSummary = {
    runId,
    checkout,
    workflow: options.workflow,
    status: 'interrupted',
    result:
      options.workflow === 'quality'
        ? { passed: null, checks: [] }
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
  try {
    const configuration = loadConfiguration(checkout);
    if (options.workflow !== 'quality' && !options.request?.trim())
      throw new InputError('请求不能为空');
    let target: string | undefined;
    if (options.workflow === 'plan' || options.workflow === 'document') {
      if (!options.target) throw new InputError('需要 --target');
      try {
        target = safePath(checkout, options.target);
      } catch (cause) {
        throw new InputError(String(cause));
      }
      if (relative(checkout, target).split('/').includes('.git'))
        throw new InputError('输出目标不能是 Git 元数据');
      if (options.workflow === 'plan' && !target.endsWith('.md'))
        throw new InputError('规格目标必须是 .md 文件');
      if (
        configuration.protectedPaths.some(
          (path) =>
            target === path ||
            target?.startsWith(`${path}/`) ||
            path.startsWith(`${target}/`),
        )
      )
        throw new InputError('输出目标与保护清单冲突');
    }
    options.signal.throwIfAborted();
    history = openHistory(join(options.dataRoot, 'sofa.db'));
    history.start({
      runId,
      executionId,
      checkout,
      workflow: options.workflow,
      request: {
        text: options.request ?? null,
        target: target ?? null,
      },
      config: configuration,
    });
    started = true;
    mkdirSync(summary.logs, { recursive: true, mode: 0o700 });
    options.progress(`运行 ${runId}：${checkout}`);
    const records = history;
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
      if (options.workflow === 'quality') {
        const name =
          configuration.quality.find((check) => check === input)?.name ??
          input.command;
        observed.push({ name, result });
      }
      records.finishCommand(id, result);
      return { result, stdout };
    }
    async function runStage(key: string, body: () => Promise<unknown>) {
      stage = records.beginStage(runId, executionId, key, 0);
      stageFinished = false;
      ordinal = 0;
      options.progress(`阶段 ${key}（业务轮次 0，尝试 1）`);
      const result = await body();
      options.signal.throwIfAborted();
      records.finishStage(stage, { status: 'completed', result });
      stageFinished = true;
    }
    if (options.workflow === 'quality') {
      const result: QualityResult = { passed: null, checks: [] };
      summary.result = result;
      await runStage('quality', () =>
        quality(
          configuration.quality,
          async (input) => {
            options.progress(`检查 ${input.name}`);
            const { result } = await command(input);
            return result;
          },
          result,
        ),
      );
    } else {
      const result: RoleWorkflowResult = { agent: null, commit: null };
      summary.result = result;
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
              output.role === 'documenter'
            ))
              throw cause;
          }
        }
        return paths.map((path) => relative(checkout, path));
      }
      await roleWorkflow(options.workflow, options.request ?? '', target, {
        async role(role, input) {
          let output: RoleResult | null = null;
          await runStage(role, async () => {
            const directory = join(summary.logs, role);
            mkdirSync(directory, { mode: 0o700 });
            const record = await callAgent({
              checkout,
              role,
              request: input,
              settings: configuration.roles[role] ?? configuration.defaults,
              protectedPaths: configuration.protectedPaths,
              directory,
              execute: command,
              record(record) {
                result.agent = record;
                summary.usage = record.usage;
              },
            });
            if (record.error || !record.result)
              throw new Error(record.error ?? '角色没有完整结果');
            files(record.result);
            output = record.result;
            return record;
          });
          if (!output) throw new Error('角色阶段结果缺失');
          return output;
        },
        validate: files,
        async commit(paths, message) {
          await runStage(
            options.workflow === 'plan' ? 'spec-commit' : 'document-commit',
            async () => {
              return commitFiles(
                checkout,
                paths,
                message,
                command,
                (observed) => {
                  result.commit = observed;
                },
              );
            },
          );
        },
      });
    }
    summary.status = 'completed';
  } catch (cause) {
    if (!started) startupFailure = { cause };
    if ('checks' in summary.result) summary.result.checks = observed;
    summary.error = errorDetails(cause);
    if (stage && !stageFinished) {
      try {
        history?.finishStage(stage, {
          status: 'interrupted',
          result: summary.result,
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
      summary.resume =
        '阶段级 resume 入口在实施项 4 交付；已保存阶段及尝试，当前可从新 run 重新执行';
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
    summary.resume = '运行结束保存或资源释放失败，请按运行 ID 核查已保存事实';
  return summary;
}
