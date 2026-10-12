import { constants, accessSync, realpathSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { ProcessOperationError } from '../processes/index.js';
import type { CommandResult, ManagedProcess } from '../processes/index.js';
import { createCollector } from './events.js';
import { createDelegationTracker } from './delegation.js';
import {
  CodexProtocolError,
  createProtocolReader,
  createRpc,
  object,
  string,
} from './protocol.js';
import type {
  CodexEvent,
  CodexTurnDependencies,
  CodexTurnError,
  CodexTurnOptions,
  CodexTurnResult,
} from './types.js';

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
class Stop extends Error {
  constructor(
    readonly reason: 'timeout' | 'aborted' | 'exited',
    cause?: unknown,
  ) {
    super(`Codex ${reason}`, { cause });
  }
}
function validate(options: CodexTurnOptions) {
  if (!isAbsolute(options.cwd)) throw new TypeError('Codex cwd 必须是绝对路径');
  for (const [name, value] of Object.entries({
    model: options.model,
    effort: options.effort,
    developerInstructions: options.developerInstructions,
    prompt: options.prompt,
  }))
    string(value, name);
  if (options.threadId !== undefined) string(options.threadId, 'threadId');
  for (const [name, value] of Object.entries({
    startupTimeoutMs: options.startupTimeoutMs,
    turnTimeoutMs: options.turnTimeoutMs,
    shutdownGraceMs: options.shutdownGraceMs,
  }))
    if (
      !Number.isSafeInteger(value) ||
      value < (name === 'shutdownGraceMs' ? 0 : 1) ||
      value > 2_147_483_647
    )
      throw new RangeError(`${name} 超出允许的毫秒范围`);
  if (options.sandbox.networkAccess !== false)
    throw new TypeError('命令网络访问必须关闭');
  if (
    options.sandbox.type === 'workspaceWrite' &&
    options.sandbox.writableRoots.some((path) => !isAbsolute(path))
  )
    throw new TypeError('writableRoots 必须是绝对路径');
}
function executable(path: string | undefined): string {
  if (path !== undefined && !isAbsolute(path))
    throw new TypeError('Codex 可执行路径必须是绝对路径');
  const candidates = path
    ? [path]
    : (process.env.PATH ?? '')
        .split(delimiter)
        .filter(isAbsolute)
        .map((directory) => join(directory, 'codex'));
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return realpathSync(candidate);
    } catch {
      /* 继续查找 PATH 中可执行的 Codex。 */
    }
  }
  throw new Error(`找不到可执行的 Codex：${path ?? 'PATH'}`);
}
function error(kind: CodexTurnError['kind'], cause: unknown): CodexTurnError {
  return {
    kind,
    message:
      cause &&
      typeof cause === 'object' &&
      'message' in cause &&
      typeof cause.message === 'string'
        ? cause.message
        : String(cause),
    cause,
  };
}

/** 每次拥有一个 app-server 连接，运行一个主 turn 并有界收尾；调用方继续拥有进程范围。
 * 运行故障返回结构化结果，输入误用在启动前抛错。不安装信号监听器、不打开数据库。
 */
export async function executeCodexTurn(
  options: CodexTurnOptions,
  dependencies: CodexTurnDependencies,
): Promise<CodexTurnResult> {
  validate(options);
  if (
    options.executablePath !== undefined &&
    !isAbsolute(options.executablePath)
  )
    throw new TypeError('Codex 可执行路径必须是绝对路径');
  const collector = createCollector();
  const policy = options.subagents ?? {
    enabled: false,
    maxConcurrent: 6,
    role: 'sofa_recon',
  };
  if (
    typeof policy.enabled !== 'boolean' ||
    !Number.isSafeInteger(policy.maxConcurrent) ||
    policy.maxConcurrent < 1 ||
    policy.maxConcurrent > 6 ||
    !/^[A-Za-z][A-Za-z0-9_-]*$/.test(policy.role)
  )
    throw new TypeError('Codex 调查委派策略无效');
  if (policy.enabled && (!policy.configFile || !isAbsolute(policy.configFile)))
    throw new TypeError('启用委派必须提供调查角色配置的绝对路径');
  const delegation = createDelegationTracker(policy);
  let activeAtClose: readonly string[];
  const events: CodexEvent[] = [];
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const processes: CommandResult[] = [];
  const cleanupErrors: unknown[] = [];
  const failed = deferred<unknown>();
  const exited = deferred<CommandResult>();
  const cancelled = deferred<'aborted'>();
  const terminal = deferred<void>();
  let streamFailure: { cause: unknown } | undefined;
  let command: ManagedProcess | undefined;
  let probing: ManagedProcess | undefined;
  let completion: Promise<CommandResult> | undefined;
  let executablePath: string | null = null;
  let version: string | null = null;
  let userAgent: string | null = null;
  let threadConfiguration: Record<string, unknown> | null = null;
  let threadId: string | null = null;
  let turnId: string | null = null;
  let resultError: CodexTurnError | null = null;
  let stop: Stop | undefined;
  let turnRequested = false;
  let shutdownDeadline: number | undefined;
  let interruption: CodexTurnResult['interruption'] = null;
  const replies: Promise<void>[] = [];
  const fail = (cause: unknown) => {
    streamFailure ??= { cause };
    failed.resolve(cause);
  };
  const rpc = createRpc((value) => {
    if (!command) return Promise.reject(new Error('Codex 尚未启动'));
    return command.write(value);
  });
  const requireActive = () => {
    if (options.signal?.aborted || options.forceSignal?.aborted)
      throw new Stop(
        'aborted',
        options.signal?.reason ?? options.forceSignal?.reason,
      );
  };
  const abort = () => cancelled.resolve('aborted');
  const force = () => {
    abort();
    const activeProcess = command ?? probing;
    if (activeProcess)
      replies.push(
        activeProcess.terminate({ force: true }).then(
          () => {},
          (cause: unknown) => {
            cleanupErrors.push(cause);
          },
        ),
      );
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  options.forceSignal?.addEventListener('abort', force, { once: true });
  if (options.signal?.aborted) abort();
  if (options.forceSignal?.aborted) force();

  async function bounded<T>(
    task: Promise<T>,
    milliseconds: number,
    cancellable = true,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Stop('timeout')),
          Math.max(0, milliseconds),
        );
      });
      return await Promise.race([
        task,
        deadline,
        failed.promise.then((cause) => {
          throw cause;
        }),
        exited.promise.then((cause) => {
          throw new Stop('exited', cause);
        }),
        ...(cancellable
          ? [
              cancelled.promise.then(() => {
                throw new Stop(
                  'aborted',
                  options.signal?.reason ?? options.forceSignal?.reason,
                );
              }),
            ]
          : []),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const reader = createProtocolReader((row) => {
    if (row.kind === 'response' || row.kind === 'error') {
      rpc.observe(row);
      return;
    }
    const event: CodexEvent = {
      receivedAt: new Date().toISOString(),
      kind: row.kind,
      method: row.method,
      params: row.params,
      ...(row.id === undefined ? {} : { id: row.id }),
    };
    events.push(event);
    if (row.kind === 'server-request') {
      // SOFA 使用 auto_review；若 runtime 仍把请求交给宿主，拒绝提升权限并明确失败。
      const cause = new CodexProtocolError(
        `宿主不支持服务端请求：${row.method}`,
        row.params,
      );
      const decision =
        row.method === 'item/commandExecution/requestApproval' ||
        row.method === 'item/fileChange/requestApproval'
          ? { id: row.id, result: { decision: 'decline' } }
          : row.method === 'item/permissions/requestApproval'
            ? { id: row.id, result: { permissions: {}, scope: 'turn' } }
            : row.method === 'mcpServer/elicitation/request'
              ? { id: row.id, result: { action: 'cancel', content: null } }
              : { id: row.id, error: { code: -32601, message: cause.message } };
      replies.push(rpc.send(decision).then(() => fail(cause), fail));
      if (!streamFailure) options.onEvent?.(event);
      return;
    }
    if (row.method === 'turn/started' && threadId && !turnId) {
      const params = object(row.params, 'turn/started.params');
      if (params.threadId === threadId) {
        turnId = string(object(params.turn, 'turn').id, 'turn.id');
        collector.bind(threadId, turnId);
        delegation.bind(threadId, turnId);
      }
    }
    delegation.observe(row.method, row.params);
    collector.observe(row.method, row.params);
    if (collector.terminal) {
      delegation.finishParent();
      terminal.resolve();
    }
    if (row.method === 'model/rerouted') {
      const params = object(row.params, 'model/rerouted.params');
      if (
        params.threadId === threadId &&
        (!turnId || params.turnId === turnId) &&
        params.toModel !== options.model
      )
        throw new CodexProtocolError('runtime 改用了其他模型', params);
    }
    if (!streamFailure) options.onEvent?.(event);
  }, fail);

  try {
    requireActive();
    executablePath = executable(options.executablePath);
    const versionOutput: Buffer[] = [];
    const probeSignal = AbortSignal.any(
      [options.signal, options.forceSignal].filter(
        (signal): signal is AbortSignal => signal !== undefined,
      ),
    );
    probing = await dependencies.processes.start({
      file: executablePath,
      args: ['--version'],
      cwd: options.cwd,
      kind: 'codex-version',
      timeoutMs: options.startupTimeoutMs,
      signal: probeSignal,
      onStdout: (chunk) => versionOutput.push(chunk),
    });
    if (options.forceSignal?.aborted) force();
    const probeResult = await probing.wait();
    probing = undefined;
    processes.push(probeResult);
    cleanupErrors.push(...probeResult.errors);
    if (probeResult.status === 'unknown')
      cleanupErrors.push(
        new Error('Codex 版本进程退出未确认', { cause: probeResult }),
      );
    if (options.signal?.aborted || options.forceSignal?.aborted)
      throw new Stop(
        'aborted',
        options.signal?.reason ?? options.forceSignal?.reason,
      );
    if (probeResult.stopReason === 'timeout') throw new Stop('timeout');
    if (
      probeResult.status !== 'exited' ||
      probeResult.exitCode !== 0 ||
      probeResult.errors.length
    )
      throw new Error('Codex 版本探测失败', { cause: probeResult });
    const match = /^codex(?:-cli)?\s+(\S+)\s*$/m.exec(
      Buffer.concat(versionOutput).toString('utf8'),
    );
    version = match?.[1] ?? null;
    if (!version) throw new Error('Codex 版本输出无法识别');
    if (
      options.expectedRuntime &&
      (options.expectedRuntime.executablePath !== executablePath ||
        options.expectedRuntime.version !== version)
    )
      throw new Error('已保存 thread 的 Codex runtime 不兼容');
    command = await dependencies.processes.start({
      file: executablePath,
      args: ['app-server', '--listen', 'stdio://'],
      cwd: options.cwd,
      kind: 'codex-app-server',
      // 取消由 Adapter 先发协议中断，再交由受管进程收尾；这里不直接绑定 OS 取消。
      onStdout(chunk) {
        stdout.push(chunk);
        reader.push(chunk);
      },
      onStderr: (chunk) => stderr.push(chunk),
    });
    completion = command.wait().then((result) => {
      reader.end();
      exited.resolve(result);
      rpc.close(new Stop('exited', result));
      return result;
    });
    if (options.forceSignal?.aborted) force();
    const startupDeadline = performance.now() + options.startupTimeoutMs;
    const startup = (method: string, params: unknown) => {
      requireActive();
      return bounded(
        rpc.request(method, params),
        startupDeadline - performance.now(),
      );
    };
    const initialized = object(
      await startup('initialize', {
        clientInfo: { name: 'sofa', title: 'SOFA', version: '0.0.0' },
        capabilities: { experimentalApi: true },
      }),
      'initialize.result',
    );
    userAgent = string(initialized.userAgent, 'initialize.userAgent');
    requireActive();
    await bounded(
      rpc.send({ method: 'initialized', params: {} }),
      startupDeadline - performance.now(),
    );

    let cursor: string | null = null;
    const cursors = new Set<string>();
    let supported = false;
    do {
      const catalog = object(
        await startup('model/list', {
          includeHidden: true,
          limit: 100,
          cursor,
        }),
        'model/list.result',
      );
      if (!Array.isArray(catalog.data))
        throw new CodexProtocolError('模型列表无效');
      for (const value of catalog.data) {
        const model = object(value, 'model');
        if (model.model !== options.model) continue;
        if (
          !Array.isArray(model.supportedReasoningEfforts) ||
          !model.supportedReasoningEfforts.some(
            (value: unknown) =>
              object(value, 'reasoningEffort').reasoningEffort ===
              options.effort,
          )
        )
          throw new CodexProtocolError(`模型不支持推理等级：${options.effort}`);
        supported = true;
      }
      cursor =
        catalog.nextCursor === null
          ? null
          : string(catalog.nextCursor, 'nextCursor');
      if (cursor && cursors.has(cursor))
        throw new CodexProtocolError('模型列表游标重复');
      if (cursor) cursors.add(cursor);
    } while (!supported && cursor);
    if (!supported)
      throw new CodexProtocolError(`模型不可用：${options.model}`);

    const config = {
      model_reasoning_effort: options.effort,
      web_search: 'disabled',
      features: { fast_mode: options.fastMode },
      agents: {
        enabled: policy.enabled,
        max_concurrent_threads_per_session: policy.maxConcurrent,
        interrupt_message: true,
        ...(policy.enabled
          ? {
              [policy.role]: {
                description: 'SOFA 只读调查子代理',
                config_file: policy.configFile,
              },
            }
          : {}),
      },
      ...(options.sandbox.type === 'workspaceWrite'
        ? {
            sandbox_workspace_write: {
              writable_roots: options.sandbox.writableRoots,
              network_access: false,
              exclude_tmpdir_env_var: options.sandbox.excludeTmpdirEnvVar,
              exclude_slash_tmp: options.sandbox.excludeSlashTmp,
            },
          }
        : {}),
    };
    const resumed = options.threadId !== undefined;
    const thread = object(
      await startup(resumed ? 'thread/resume' : 'thread/start', {
        ...(resumed ? { threadId: options.threadId } : { serviceName: 'sofa' }),
        cwd: options.cwd,
        model: options.model,
        serviceTier: options.fastMode ? 'fast' : 'default',
        approvalPolicy: 'on-request',
        approvalsReviewer: 'auto_review',
        sandbox:
          options.sandbox.type === 'readOnly' ? 'read-only' : 'workspace-write',
        developerInstructions: options.developerInstructions,
        config,
      }),
      'thread.result',
    );
    threadId = string(object(thread.thread, 'thread').id, 'thread.id');
    if (resumed && threadId !== options.threadId)
      throw new CodexProtocolError('续接返回了不同 thread');
    threadConfiguration = Object.fromEntries(
      [
        'model',
        'modelProvider',
        'serviceTier',
        'cwd',
        'approvalPolicy',
        'approvalsReviewer',
        'sandbox',
        'reasoningEffort',
        'instructionSources',
      ].map((key) => [key, thread[key] ?? null]),
    );
    if (
      thread.model !== options.model ||
      thread.cwd !== options.cwd ||
      thread.approvalPolicy !== 'on-request' ||
      thread.approvalsReviewer !== 'auto_review' ||
      thread.reasoningEffort !== options.effort
    )
      throw new CodexProtocolError(
        'runtime 未应用必要的 thread 配置',
        threadConfiguration,
      );
    if (
      options.fastMode
        ? thread.serviceTier !== 'fast'
        : thread.serviceTier !== 'default' && thread.serviceTier !== null
    )
      throw new CodexProtocolError(
        'runtime 未应用所需服务等级',
        thread.serviceTier,
      );
    const sandbox = object(thread.sandbox, 'sandbox');
    if (
      sandbox.type !== options.sandbox.type ||
      sandbox.networkAccess !== false
    )
      throw new CodexProtocolError('runtime 未应用必要权限', sandbox);
    if (options.sandbox.type === 'workspaceWrite') {
      const roots = sandbox.writableRoots;
      if (
        !Array.isArray(roots) ||
        roots.length !== options.sandbox.writableRoots.length ||
        !roots.every(
          (path: unknown) =>
            typeof path === 'string' &&
            options.sandbox.type === 'workspaceWrite' &&
            options.sandbox.writableRoots.includes(path),
        ) ||
        sandbox.excludeTmpdirEnvVar !== options.sandbox.excludeTmpdirEnvVar ||
        sandbox.excludeSlashTmp !== options.sandbox.excludeSlashTmp
      )
        throw new CodexProtocolError('runtime 未应用写入范围', sandbox);
    }

    requireActive();
    const turnDeadline = performance.now() + options.turnTimeoutMs;
    turnRequested = true;
    const response = object(
      await bounded(
        rpc.request('turn/start', {
          threadId,
          input: [{ type: 'text', text: options.prompt }],
          cwd: options.cwd,
          model: options.model,
          effort: options.effort,
          serviceTier: options.fastMode ? 'fast' : 'default',
          approvalPolicy: 'on-request',
          approvalsReviewer: 'auto_review',
          sandboxPolicy: options.sandbox,
          ...(options.outputSchema === undefined
            ? {}
            : { outputSchema: options.outputSchema }),
        }),
        turnDeadline - performance.now(),
      ),
      'turn/start.result',
    );
    const turn = object(response.turn, 'turn');
    const acknowledgedTurnId = string(turn.id, 'turn.id');
    if (turnId && turnId !== acknowledgedTurnId)
      throw new CodexProtocolError('turn 响应与通知身份冲突');
    turnId = acknowledgedTurnId;
    collector.bind(threadId, turnId);
    delegation.bind(threadId, turnId);
    if (turn.status !== 'inProgress')
      collector.observe('turn/completed', { threadId, turn });
    if (collector.terminal) terminal.resolve();
    await bounded(terminal.promise, turnDeadline - performance.now());
    delegation.finishParent();
    if (collector.terminal === 'failed')
      resultError = error(
        'runtime',
        collector.error ?? new Error('turn failed'),
      );
  } catch (cause) {
    if (cause instanceof Stop) {
      stop = cause;
      if (!turnRequested && cause.reason !== 'aborted')
        resultError = error(
          'runtime',
          new Error('Codex 启动未完成', { cause }),
        );
    } else
      resultError = error(
        cause instanceof CodexProtocolError || cause instanceof TypeError
          ? 'protocol'
          : 'runtime',
        cause,
      );
    if (cause instanceof ProcessOperationError && cause.cleanup) {
      processes.push(cause.cleanup);
      cleanupErrors.push(...cause.cleanup.errors);
      if (cause.cleanup.status === 'unknown')
        cleanupErrors.push(
          new Error('Codex 启动后退出未确认', { cause: cause.cleanup }),
        );
    }
  } finally {
    if (stop && stop.reason !== 'exited') {
      shutdownDeadline = performance.now() + options.shutdownGraceMs;
      interruption = {
        reason: stop.reason,
        response: 'unavailable',
        cause: stop.cause,
      };
      // 二次取消已转为 OS 强制收尾，连接可能关闭，不再向它发起协议请求。
      if (command && threadId && turnId && !options.forceSignal?.aborted) {
        try {
          await bounded(
            rpc.request('turn/interrupt', { threadId, turnId }),
            shutdownDeadline - performance.now(),
            false,
          );
          interruption = { ...interruption, response: 'acknowledged' };
        } catch (cause) {
          interruption = { ...interruption, response: 'failed', cause };
          // 中断确认超时或 runtime 已退出时继续 OS 收尾；响应事实单独保留。
          // 真正的流/协议失败仍算收尾失败，实际退出是否成立由下方进程证明决定。
          if (!(
            cause instanceof Stop &&
            (cause.reason === 'timeout' || cause.reason === 'exited')
          ))
            cleanupErrors.push(cause);
        }
        if (!collector.terminal && !streamFailure) {
          try {
            await bounded(
              terminal.promise,
              shutdownDeadline - performance.now(),
              false,
            );
          } catch (cause) {
            if (!(cause instanceof Stop)) fail(cause);
          }
        }
      }
    }
    activeAtClose = delegation.activeThreadIds;
    if (command && completion) {
      try {
        shutdownDeadline ??= performance.now() + options.shutdownGraceMs;
        let inputError: unknown;
        try {
          await bounded(
            command.endInput(),
            shutdownDeadline - performance.now(),
            false,
          );
        } catch (cause) {
          inputError = cause;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        let processResult: CommandResult;
        try {
          const deadline = new Promise<null>((resolve) => {
            timer = setTimeout(
              () => resolve(null),
              Math.max(
                0,
                (shutdownDeadline ?? performance.now()) - performance.now(),
              ),
            );
          });
          processResult =
            (await Promise.race([completion, deadline])) ??
            (await command.terminate({
              force: options.forceSignal?.aborted ?? false,
            }));
        } finally {
          if (timer) clearTimeout(timer);
        }
        processes.push(processResult);
        cleanupErrors.push(...processResult.errors);
        if (processResult.status === 'unknown')
          cleanupErrors.push(
            new Error('Codex 实际进程退出未确认', { cause: processResult }),
          );
        if (inputError !== undefined && processResult.status !== 'exited')
          cleanupErrors.push(inputError);
        if (
          processResult.stopReason === 'failure' ||
          (processResult.status === 'exited' &&
            processResult.stopReason === null &&
            (processResult.exitCode !== 0 || processResult.signal !== null))
        )
          resultError ??= error(
            'process',
            new Error('Codex 进程异常退出', { cause: processResult }),
          );
      } catch (cause) {
        cleanupErrors.push(cause);
      }
    }
    rpc.close(new Error('Codex 连接已关闭'));
    await Promise.allSettled(replies);
    options.signal?.removeEventListener('abort', abort);
    options.forceSignal?.removeEventListener('abort', force);
  }
  if (streamFailure) {
    if (!resultError) resultError = error('protocol', streamFailure.cause);
    else if (resultError.cause !== streamFailure.cause)
      cleanupErrors.push(streamFailure.cause);
  }
  if (!resultError && stop?.reason === 'timeout')
    resultError = error('timeout', stop);
  if (!resultError && stop?.reason === 'aborted')
    resultError = error('interrupted', stop);
  let status: CodexTurnResult['status'];
  if (resultError)
    status =
      resultError.kind === 'timeout' || resultError.kind === 'interrupted'
        ? 'interrupted'
        : 'failed';
  else if (collector.terminal) {
    status = collector.terminal;
    if (status !== 'completed')
      resultError = error(
        status === 'interrupted' ? 'interrupted' : 'runtime',
        collector.error ?? new Error(`turn ${status}`),
      );
  } else {
    status = 'outcome_unknown';
    resultError = error(
      'outcome_unknown',
      new Error('Codex 流结束但未取得可识别的主 turn 终态', {
        cause: stop?.cause,
      }),
    );
  }
  const supervised = delegation.snapshot();
  if (
    supervised.violations.length &&
    (!resultError ||
      resultError.kind === 'runtime' ||
      resultError.kind === 'outcome_unknown')
  ) {
    const original = resultError;
    resultError = error(
      'subagent_policy',
      new Error(supervised.violations.join('；'), { cause: original?.cause }),
    );
    status = 'failed';
  }
  return {
    status,
    error: resultError,
    terminalStatus: collector.terminal,
    threadId,
    turnId,
    events,
    ...collector.snapshot(),
    delegation: {
      policy,
      ...supervised,
      cleanupRequired: activeAtClose.length > 0,
      activeAtClose,
      runtimeClosed:
        command !== undefined &&
        processes.some(
          (row) =>
            row.recordId === command?.recordId && row.status === 'exited',
        ),
    },
    stdout: Buffer.concat(stdout).toString('utf8'),
    stderr: Buffer.concat(stderr).toString('utf8'),
    runtime: { executablePath, version, userAgent, threadConfiguration },
    interruption,
    processes,
    cleanupErrors,
  };
}
