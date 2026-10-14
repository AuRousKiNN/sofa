import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadConfiguration, InputError } from '../settings/index.js';
import { acquireCheckout } from '../locking/index.js';
import { openHistory, errorDetails } from '../history/index.js';
import type { History } from '../history/index.js';
import { createCommandScope } from '../commands/index.js';
import { quality } from '../builtin/index.js';
import type { QualityResult } from '../builtin/index.js';

export interface ExecutionSummary {
  runId: string;
  checkout: string;
  workflow: 'quality';
  status: 'completed' | 'interrupted';
  result: QualityResult;
  error: string | null;
  cleanupErrors: string[];
  logs: string;
  resume: string | null;
  usage: null;
}
/** 此范围拥有锁、数据库和全部命令；完成有限收尾后保存结果，finally 释放资源。 */
export async function executeQuality(options: {
  directory: string;
  dataRoot: string;
  signal: AbortSignal;
  progress(message: string): void;
}): Promise<ExecutionSummary> {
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
    workflow: 'quality',
    status: 'interrupted',
    result: { passed: null, checks: [] },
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
    options.signal.throwIfAborted();
    history = openHistory(join(options.dataRoot, 'sofa.db'));
    history.start({
      runId,
      executionId,
      checkout,
      workflow: 'quality',
      request: {},
      config: configuration,
    });
    started = true;
    mkdirSync(summary.logs, { recursive: true, mode: 0o700 });
    options.progress(`运行 ${runId}：${checkout}`);
    stage = history.beginStage(runId, executionId, 'quality', 0);
    const records = history,
      attemptId = stage.attemptId;
    options.progress('阶段 quality（业务轮次 0，尝试 1）');
    await quality(
      configuration.quality,
      async (command, ordinal) => {
        options.signal.throwIfAborted();
        const id = randomUUID();
        const stdout = join(summary.logs, `${id}.stdout.log`),
          stderr = join(summary.logs, `${id}.stderr.log`);
        records.startCommand({
          id,
          attemptId,
          ordinal,
          name: command.name,
          command: command.command,
          args: command.args,
          cwd: command.cwd,
          stdout,
          stderr,
        });
        options.progress(`检查 ${command.name}`);
        const result = await scope.execute(command, { stdout, stderr });
        observed.push({ name: command.name, result });
        records.finishCommand(id, result);
        options.progress(
          `${command.name}：${result.status}，退出码 ${result.exitCode ?? '未知'}`,
        );
        return result;
      },
      summary.result,
    );
    options.signal.throwIfAborted();
    history.finishStage(stage, { status: 'completed', result: summary.result });
    stageFinished = true;
    summary.status = 'completed';
  } catch (cause) {
    if (!started) startupFailure = { cause };
    summary.result.checks = observed;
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
        '阶段级 resume 入口在实施项 4 交付；已保存阶段及尝试，当前可从新 run 重跑 quality';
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
