import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type {
  QualityCheckConfiguration,
  QualityCheckResult,
  QualityCheckStatus,
} from '../../workflow-contract.js';
import { ProcessOperationError } from '../processes/index.js';
import type { CommandResult } from '../processes/index.js';
import { CheckOperationError, CheckUsageError } from './types.js';
import type {
  CheckContext,
  CheckRecord,
  Checks,
  ChecksOptions,
} from './types.js';
import { checkRepository } from './repository.js';
import { diagnostic, message } from './values.js';

function absolute(path: string): void {
  if (!isAbsolute(path) || path.includes('\0'))
    throw new CheckUsageError('检查工作区和资料路径必须为有效绝对路径');
}
function selection(input: unknown, required: readonly string[]): string[] {
  if (input === undefined) return [...required];
  if (!Array.isArray(input) || !input.length)
    throw new CheckUsageError('检查选择必须为非空登记名称数组');
  const names: readonly unknown[] = input;
  return names.map((name) => {
    if (typeof name !== 'string')
      throw new CheckUsageError('检查选择必须为非空登记名称数组');
    return name;
  });
}
function classify(
  result: CommandResult | null,
  cause: unknown,
): QualityCheckStatus {
  if (result?.stopReason === 'aborted') return 'cancelled';
  if (result?.stopReason === 'timeout') return 'timed-out';
  if (result?.status === 'not-started' || result === null) return 'not-started';
  if (result.status === 'unknown') return 'unknown';
  return cause === null &&
    result.exitCode === 0 &&
    result.signal === null &&
    result.stopReason === null &&
    result.errors.length === 0
    ? 'passed'
    : 'failed';
}
/** 文件按字节写入，内存只保留有限尾部；多个 write 也须完整消费短写。 */
function logStream(path: string, errors: unknown[]) {
  const decoder = new StringDecoder('utf8');
  let tail = '',
    descriptor: number | undefined;
  let failed = false;
  return {
    open() {
      descriptor = openSync(path, 'wx', 0o600);
    },
    consume(chunk: Buffer) {
      tail = (tail + decoder.write(chunk)).slice(-4000);
      if (failed) return;
      try {
        if (descriptor === undefined) throw new Error('日志尚未打开');
        let offset = 0;
        while (offset < chunk.length) {
          const written = writeSync(
            descriptor,
            chunk,
            offset,
            chunk.length - offset,
          );
          if (!written) throw new Error('日志短写未取得进展');
          offset += written;
        }
      } catch (cause) {
        failed = true;
        errors.push(cause);
        throw cause;
      }
    },
    close() {
      tail = (tail + decoder.end()).slice(-4000);
      if (descriptor === undefined) return false;
      try {
        fsyncSync(descriptor);
      } catch (cause) {
        failed = true;
        errors.push(cause);
      }
      try {
        closeSync(descriptor);
      } catch (cause) {
        failed = true;
        errors.push(cause);
      }
      descriptor = undefined;
      return !failed;
    },
    tail: () => tail,
  };
}

export function createChecks(options: ChecksOptions): Checks {
  const { database, processes, validateConfiguration } = options;
  if (database.scope !== 'global') throw new TypeError('检查使用全局数据库');
  async function execute(
    context: CheckContext,
    name: string,
    spec: QualityCheckConfiguration,
  ): Promise<QualityCheckResult> {
    const file = spec.argv[0];
    if (!file) throw new CheckUsageError('检查缺少可执行程序');
    const base = join(
      context.dataPath,
      'logs',
      `host-${processes.host.id}-check-${randomUUID()}`,
    );
    const stdoutPath = `${base}.stdout.log`,
      stderrPath = `${base}.stderr.log`;
    let saved: CheckRecord;
    try {
      saved = database.transaction((db) => {
        const record = checkRepository(db).begin({
          runId: processes.host.runId,
          hostProcessId: processes.host.id,
          name,
          area: spec.area,
          operation: spec.operation,
          argv: JSON.stringify(spec.argv),
          cwd: context.workspacePath,
          timeoutSeconds: spec.timeout_seconds,
          startedAt: new Date().toISOString(),
          status: 'running',
          stdoutPath,
          stderrPath,
        });
        context.onRecord(record, db);
        return record;
      });
    } catch (cause) {
      throw new CheckOperationError(null, 'record', cause);
    }
    const clock = performance.now();
    const logErrors: unknown[] = [],
      cleanupErrors: unknown[] = [];
    const stdout = logStream(stdoutPath, logErrors),
      stderr = logStream(stderrPath, logErrors);
    let result: CommandResult | null = null;
    let cause: unknown = null;
    let logsOpened = false;
    try {
      context.onProgress?.(saved);
      mkdirSync(join(context.dataPath, 'logs'), {
        recursive: true,
        mode: 0o700,
      });
      stdout.open();
      stderr.open();
      logsOpened = true;
      const child = await processes.start({
        file,
        args: spec.argv.slice(1),
        cwd: context.workspacePath,
        kind: `quality:${name}`,
        timeoutMs: spec.timeout_seconds * 1000,
        signal: context.signal,
        onStdout: (chunk) => stdout.consume(chunk),
        onStderr: (chunk) => stderr.consume(chunk),
      });
      try {
        await child.endInput();
      } catch (error) {
        cause = error;
        result = await child.terminate();
      }
      result = await child.wait();
    } catch (error) {
      cause = error;
      if (error instanceof ProcessOperationError) result = error.cleanup;
      if (!logsOpened) logErrors.push(error);
    }
    const stdoutComplete = stdout.close(),
      stderrComplete = stderr.close();
    const durationSeconds = (performance.now() - clock) / 1000;
    const logsComplete =
      logsOpened &&
      stdoutComplete &&
      stderrComplete &&
      result?.status !== 'unknown' &&
      (result === null ||
        result.status === 'not-started' ||
        result.errors.length === 0);
    const status =
      context.signal.aborted && result === null
        ? 'cancelled'
        : classify(result, cause);
    const executionCause =
      cause instanceof ProcessOperationError
        ? cause.cause
        : (cause ?? result?.errors[0] ?? null);
    // 普通启动失败是可记录的业务失败；其他 I/O、登记或退出证据错误使证据不完整。
    const infrastructure =
      logErrors.length > 0 ||
      result?.status === 'unknown' ||
      (cause instanceof ProcessOperationError && cause.operation !== 'start') ||
      (result !== null &&
        result.status !== 'not-started' &&
        result.errors.length > 0);
    const primary =
      executionCause ??
      (status === 'passed'
        ? null
        : new Error(
            `检查 ${name} ${status}${result?.status === 'exited' ? `，退出码 ${result.exitCode}` : ''}`,
          ));
    cleanupErrors.push(
      ...logErrors.filter((error) => error !== executionCause),
      ...(result?.errors ?? []).filter(
        (error) => error !== executionCause && !logErrors.includes(error),
      ),
    );
    const report: QualityCheckResult = Object.freeze({
      name,
      area: spec.area,
      operation: spec.operation,
      argv: spec.argv,
      cwd: context.workspacePath,
      status,
      passed: status === 'passed',
      exitCode: result?.status === 'exited' ? result.exitCode : null,
      signal: result?.status === 'exited' ? result.signal : null,
      durationSeconds,
      stdoutPath,
      stderrPath,
      outputTail: (stdout.tail() + stderr.tail()).slice(-4000),
      error: primary === null ? null : message(primary),
    });
    try {
      database.transaction((db) =>
        checkRepository(db).complete(saved.id, processes.host.id, {
          endedAt: new Date().toISOString(),
          durationSeconds,
          status: infrastructure || !logsComplete ? 'evidence-failed' : status,
          processRecordId: result?.recordId ?? null,
          exitCode: report.exitCode,
          signal: report.signal,
          stdoutPath,
          stderrPath,
          logsComplete,
          outputTail: report.outputTail,
          processResult:
            result === null
              ? null
              : JSON.stringify({
                  ...result,
                  errors: result.errors.map((error) => diagnostic(error)),
                }),
          error: primary === null ? null : JSON.stringify(diagnostic(primary)),
          cleanupErrors: JSON.stringify(
            cleanupErrors.map((error) => diagnostic(error)),
          ),
        }),
      );
    } catch (error) {
      throw new CheckOperationError(
        saved.id,
        'evidence',
        primary ?? error,
        primary === null ? cleanupErrors : [...cleanupErrors, error],
      );
    }
    const completed = checkRepository(database.db).get(saved.id);
    if (!completed) throw new Error('已保存检查记录缺失');
    context.onProgress?.(completed);
    if (infrastructure || !logsComplete)
      throw new CheckOperationError(
        saved.id,
        'evidence',
        primary ?? cleanupErrors[0] ?? new Error('检查证据不完整'),
        cleanupErrors,
      );
    return report;
  }
  return {
    async run(context, names) {
      if (context.workspaceAccess !== 'write')
        throw new CheckUsageError('只读工作区不能调用宿主质量检查');
      absolute(context.workspacePath);
      absolute(context.dataPath);
      context.signal.throwIfAborted();
      const quality = validateConfiguration(context.configuration);
      const required = Object.keys(quality.checks).filter(
        (name) => !Object.hasOwn(quality.not_applicable, name),
      );
      const selected = [...new Set(selection(names, required))];
      for (const name of selected) {
        if (!Object.hasOwn(quality.checks, name))
          throw new CheckUsageError(`未登记检查：${name}`);
        if ((quality.checks[name]?.timeout_seconds ?? 0) > 2_147_483)
          throw new CheckUsageError(`检查超时超出受管进程上限：${name}`);
        if (Object.hasOwn(quality.not_applicable, name))
          throw new CheckUsageError(`检查已声明不适用：${name}`);
      }
      for (const name of required)
        if (!selected.includes(name))
          throw new CheckUsageError(
            `不能排除必跑检查：${name}；不适用须登记理由`,
          );
      // test 不依赖用户字典或选择顺序，始终先执行。
      selected.sort((a, b) => (a === 'test' ? -1 : b === 'test' ? 1 : 0));
      const checks: QualityCheckResult[] = [];
      for (const name of selected) {
        context.signal.throwIfAborted();
        const spec = quality.checks[name];
        if (!spec) throw new CheckUsageError(`未登记检查：${name}`);
        checks.push(await execute(context, name, spec));
        if (context.signal.aborted) break;
      }
      return Object.freeze({
        passed:
          checks.length === selected.length &&
          checks.every((check) => check.passed),
        checks: Object.freeze(checks),
        failures: Object.freeze(
          checks
            .filter((check) => !check.passed)
            .map((check) =>
              `${check.name}: ${check.error ?? check.status}\n${check.outputTail}`.trimEnd(),
            ),
        ),
        artifacts: Object.freeze(
          checks.flatMap((check) => [check.stdoutPath, check.stderrPath]),
        ),
      });
    },
  };
}
