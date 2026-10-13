import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { processRepository } from './repository.js';
import { scopeClosure } from './closure.js';
import { inspection, processSystem } from './system.js';
import type { ProcessSystem, SystemProcess } from './system.js';
import { ProcessOperationError } from './types.js';
import type {
  CommandOptions,
  CommandResult,
  ManagedProcess,
  ProcessClosure,
  ProcessRecord,
  ProcessScope,
  ProcessScopeOptions,
  StopReason,
} from './types.js';

function duration(value: number, name: string, minimum: number): number {
  if (!Number.isInteger(value) || value < minimum || value > 60_000)
    throw new RangeError(`${name} 必须是 ${minimum}–60000 的整数`);
  return value;
}

function validate(options: CommandOptions): void {
  if (!isAbsolute(options.cwd)) throw new TypeError('命令 cwd 必须是绝对路径');
  if (!options.file || options.file.includes('\0'))
    throw new TypeError('无效命令路径');
  if (options.args?.some((arg) => arg.includes('\0')))
    throw new TypeError('命令参数包含 NUL');
  if (
    options.timeoutMs !== undefined &&
    (!Number.isSafeInteger(options.timeoutMs) ||
      options.timeoutMs < 1 ||
      options.timeoutMs > 2_147_483_647)
  )
    throw new RangeError('timeoutMs 必须是 1–2147483647 的整数');
  if (options.signal?.aborted)
    throw new Error('启动前已请求取消', { cause: options.signal.reason });
}

/** 生产入口不接受测试依赖，OS seam 留在 Module 内部。 */
export function createScope(
  options: ProcessScopeOptions,
  system: ProcessSystem,
): ProcessScope {
  const graceMs = duration(options.graceMs ?? 1000, 'graceMs', 0);
  const killWaitMs = duration(options.killWaitMs ?? 1000, 'killWaitMs', 1);
  if (!options.runId.trim()) throw new TypeError('runId 不能为空');
  const repository = processRepository(options.database);
  let host: ProcessRecord;
  try {
    const identity = system.snapshot().find((row) => row.pid === process.pid);
    if (!identity || identity.zombie)
      throw new Error('无法确认本次宿主进程身份');
    host = Object.freeze(
      repository.register({
        runId: options.runId,
        hostProcessId: null,
        kind: 'host',
        pid: identity.pid,
        startMarker: identity.startMarker,
        command: identity.command,
        startedAt: new Date().toISOString(),
      }),
    );
  } catch (cause) {
    throw new ProcessOperationError('host', cause);
  }
  let closed = false;
  let closure: Promise<ProcessClosure> | undefined;
  const executions: ReturnType<typeof launch>[] = [];

  function launch(command: CommandOptions) {
    const errors: unknown[] = [];
    let reason: StopReason | null = null;
    let forced = false;
    let deadline: number | undefined;
    let forceAt: number | undefined;
    const lifecycle: { record: ProcessRecord | null } = { record: null };
    let root: SystemProcess | null = null;
    let identityError: unknown;
    const known = new Map<number, SystemProcess>();
    const descendants = new Map<number, ProcessRecord>();
    let exit:
      { code: number | null; signal: NodeJS.Signals | null } | undefined;
    let pipesClosed = false;
    let exitedAt: number | undefined;
    let completed = false;
    let wake = () => {};
    function changed() {
      wake();
    }

    let spawnError: unknown;
    const child = spawn(command.file, [...(command.args ?? [])], {
      cwd: command.cwd,
      env: command.env ?? process.env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const spawned = new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', (error) => {
        spawnError = error;
        reject(error);
      });
    });
    child.on('error', (error) => errors.push(error));
    child.once('exit', (code, signal) => {
      exit = { code, signal };
      exitedAt = performance.now();
      changed();
    });
    child.once('close', () => {
      pipesClosed = true;
      changed();
    });
    function request(stop: StopReason, force = false) {
      reason ??= stop;
      forced ||= force;
      changed();
    }
    function failure(cause: unknown) {
      errors.push(cause);
      request('failure');
    }
    child.stdin.on('error', failure);
    for (const [stream, consume] of [
      [child.stdout, command.onStdout],
      [child.stderr, command.onStderr],
    ] as const) {
      stream.on('error', failure);
      stream.on('data', (chunk: Buffer) => {
        try {
          consume?.(chunk);
        } catch (cause) {
          failure(cause);
        }
      });
    }
    const abort = () => request('aborted');
    command.signal?.addEventListener('abort', abort, { once: true });
    if (command.signal?.aborted) abort();
    const timeout =
      command.timeoutMs === undefined
        ? undefined
        : setTimeout(() => request('timeout'), command.timeoutMs);

    function group(
      rows: readonly SystemProcess[],
    ): readonly SystemProcess[] | null {
      const members = rows.filter(
        (row) => row.group === child.pid && !row.zombie,
      );
      // 已观察到的后代离开进程组时仍可能使用业务工作区，不能以原组为空释放。
      for (const identity of known.values()) {
        const current = rows.find((row) => row.pid === identity.pid);
        if (
          current &&
          current.startMarker === identity.startMarker &&
          !current.zombie &&
          (current.group !== child.pid || current.command !== identity.command)
        )
          return null;
      }
      if (members.length === 0) return members;
      const anchored = [...known.values()].some(
        (identity) => inspection(identity, rows).status === 'alive',
      );
      if (!anchored) return null;
      for (const member of members) {
        const previous = known.get(member.pid);
        if (previous && previous.startMarker !== member.startMarker)
          return null;
        if (previous && previous.command !== member.command) return null;
        known.set(member.pid, member);
        if (member.pid !== child.pid && !descendants.has(member.pid)) {
          try {
            descendants.set(
              member.pid,
              repository.register({
                runId: host.runId,
                hostProcessId: host.id,
                kind: 'descendant',
                pid: member.pid,
                startMarker: member.startMarker,
                command: member.command,
                startedAt: new Date().toISOString(),
              }),
            );
          } catch (cause) {
            failure(cause);
          }
        }
      }
      return members;
    }

    const ready = (async () => {
      try {
        await spawned;
      } catch (cause) {
        throw new ProcessOperationError('start', cause);
      }
      try {
        const rows = system.snapshot();
        root = rows.find((row) => row.pid === child.pid) ?? null;
        if (root) {
          known.set(root.pid, root);
          group(rows);
        }
      } catch (cause) {
        identityError = cause;
        errors.push(cause);
      }
      try {
        // spawn 事件之后才写入；即使短命进程已消失，也记录实际取得的 PID。
        if (child.pid === undefined) throw new Error('实际启动后缺少 PID');
        lifecycle.record = repository.register({
          runId: host.runId,
          hostProcessId: host.id,
          kind: command.kind ?? 'command',
          pid: child.pid,
          startMarker: root?.startMarker ?? null,
          command:
            root?.command ??
            JSON.stringify([command.file, ...(command.args ?? [])]),
          startedAt: new Date().toISOString(),
        });
      } catch (cause) {
        request('failure');
        throw new ProcessOperationError('register', cause);
      }
      if (identityError !== undefined) {
        request('failure');
        throw new ProcessOperationError('identify', identityError);
      }
    })();
    // 两个 Promise 始终归属于执行范围：startup 传播起因，completion 执行失败收尾。
    const completion: Promise<CommandResult> = (async () => {
      try {
        await ready;
      } catch {
        /* 原始启动/登记错误由 startup 返回。 */
      }
      let termSent = false;
      let killSent = false;
      let result: CommandResult;
      while (true) {
        if (spawnError && child.pid === undefined) {
          result = {
            status: 'not-started',
            pid: null,
            recordId: null,
            stopReason: reason,
            evidence: 'spawn-failed',
            errors,
          };
          break;
        }
        let members: readonly SystemProcess[] | null = null;
        if (
          exit &&
          !pipesClosed &&
          exitedAt !== undefined &&
          performance.now() - exitedAt >= killWaitMs
        ) {
          if (reason === null)
            failure(
              new Error(`子进程退出后输出管道未在期限内关闭：${child.pid}`),
            );
        }
        if (reason !== null) {
          try {
            members = group(system.snapshot());
          } catch (cause) {
            if (errors.length === 0) errors.push(cause);
          }
        }
        if (exit && pipesClosed && (reason === null || members?.length === 0)) {
          result = {
            status: 'exited',
            pid: child.pid ?? 0,
            recordId: lifecycle.record?.id ?? null,
            stopReason: reason,
            exitCode: exit.code,
            signal: exit.signal,
            evidence: 'child-exit-and-pipes-closed',
            errors,
          };
          break;
        }
        if (reason !== null) {
          const now = performance.now();
          // 分别保存升级时刻与退出期限；零宽限不通过浮点加减反推升级时刻。
          forceAt ??= now + graceMs;
          deadline ??= forceAt + killWaitMs;
          const kill = forced || now >= forceAt;
          if (
            members &&
            members.length > 0 &&
            ((!kill && !termSent) || (kill && !killSent))
          ) {
            try {
              // snapshot 中至少一个已认领的身份仍匹配，才向独立进程组发信号。
              system.signal(child.pid ?? 0, kill ? 'SIGKILL' : 'SIGTERM');
            } catch (cause) {
              if (!(
                cause instanceof Error &&
                'code' in cause &&
                cause.code === 'ESRCH'
              ))
                errors.push(cause);
            }
            if (kill) killSent = true;
            else termSent = true;
          }
          if (forced && deadline > now + killWaitMs)
            deadline = now + killWaitMs;
          if (now >= deadline) {
            if (errors.length === 0)
              errors.push(
                new Error(`无法确认受管进程组及输出管道退出：${child.pid}`),
              );
            result = {
              status: 'unknown',
              pid: child.pid ?? 0,
              recordId: lifecycle.record?.id ?? null,
              stopReason: reason,
              errors,
            };
            break;
          }
        }
        // 正常等待依赖事件；只有有限清理期间才轮询核查。
        await new Promise<void>((resolve) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          wake = () => {
            if (timer) clearTimeout(timer);
            resolve();
          };
          if (reason !== null) timer = setTimeout(wake, 25);
          else if (exitedAt !== undefined)
            timer = setTimeout(
              wake,
              Math.max(1, killWaitMs - (performance.now() - exitedAt)),
            );
        });
      }
      if (exit && lifecycle.record) {
        try {
          repository.ended(lifecycle.record, exit.code, exit.signal);
        } catch (cause) {
          errors.push(cause);
        }
      }
      for (const descendant of descendants.values()) {
        const identity = known.get(descendant.pid);
        if (!identity) continue;
        try {
          if (inspection(identity, system.snapshot()).status === 'exited')
            repository.ended(descendant, null, null);
        } catch (cause) {
          errors.push(cause);
        }
      }
      if (timeout) clearTimeout(timeout);
      command.signal?.removeEventListener('abort', abort);
      child.stdin.destroy();
      if (result.status === 'unknown') {
        // 证据不足时保留现场和记录，关闭本次 I/O，允许宿主报告失败并退出。
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
      }
      completed = true;
      return result;
    })();
    const startup = (async (): Promise<ManagedProcess> => {
      try {
        await ready;
      } catch (cause) {
        const cleanup = await completion;
        if (cause instanceof ProcessOperationError)
          throw new ProcessOperationError(
            cause.operation,
            cause.cause,
            cleanup,
          );
        throw cause;
      }
      // ready 保证成功登记；避免通过非空断言将失败分支当成可用句柄。
      if (!lifecycle.record || child.pid === undefined)
        throw new Error('进程登记不变量被破坏');
      return {
        pid: child.pid,
        recordId: lifecycle.record.id,
        identity: root,
        write: (data) =>
          new Promise<void>((resolve, reject) => {
            if (closed || reason || exit) {
              reject(new Error('执行能力已关闭或进程已结束'));
              return;
            }
            child.stdin.write(data, (error) =>
              error ? reject(error) : resolve(),
            );
          }),
        endInput: () =>
          new Promise<void>((resolve, reject) => {
            if (closed || reason || exit) {
              reject(new Error('执行能力已关闭或进程已结束'));
              return;
            }
            const onError = (error: Error) => {
              cleanup();
              reject(error);
            };
            const onClose = () => {
              cleanup();
              reject(new Error('stdin 在结束写入前关闭'));
            };
            const cleanup = () => {
              child.stdin.removeListener('error', onError);
              child.stdin.removeListener('close', onClose);
            };
            child.stdin.once('error', onError);
            child.stdin.once('close', onClose);
            child.stdin.end(() => {
              cleanup();
              resolve();
            });
          }),
        wait: () => completion,
        terminate: (options) => {
          request('requested', options?.force);
          return completion;
        },
      };
    })();
    async function cleanup(): Promise<CommandResult> {
      const result = await completion;
      if (result.status === 'not-started' || reason !== null) return result;
      // 已完成命令可能留下关闭了输出的后台后代；关闭范围时才做有限核查。
      const cleanupErrors: unknown[] = [];
      const started = performance.now();
      let termSent = false;
      let killSent = false;
      while (true) {
        let members: readonly SystemProcess[] | null;
        try {
          members = group(system.snapshot());
        } catch (cause) {
          cleanupErrors.push(cause);
          break;
        }
        if (members?.length === 0) return result;
        if (members === null) {
          cleanupErrors.push(
            new Error(`后台进程归属无法确认，不发送信号：${child.pid}`),
          );
          break;
        }
        const elapsed = performance.now() - started;
        const kill = forced || elapsed >= graceMs;
        if ((!kill && !termSent) || (kill && !killSent)) {
          try {
            system.signal(child.pid ?? 0, kill ? 'SIGKILL' : 'SIGTERM');
          } catch (cause) {
            cleanupErrors.push(cause);
          }
          if (kill) killSent = true;
          else termSent = true;
        }
        if (elapsed >= (forced ? 0 : graceMs) + killWaitMs) {
          cleanupErrors.push(new Error(`后台进程清理超时：${child.pid}`));
          break;
        }
        await delay(25);
      }
      return {
        ...result,
        status: 'unknown',
        errors: [...result.errors, ...cleanupErrors],
      };
    }
    return {
      startup,
      completion,
      cleanup,
      requestClose(force = false) {
        forced ||= force;
        if (!completed) request('requested', force);
      },
    };
  }

  return {
    host,
    start: (command) => {
      if (closed) return Promise.reject(new Error('本次执行能力已关闭'));
      try {
        validate(command);
        const execution = launch(command);
        executions.push(execution);
        return execution.startup;
      } catch (cause) {
        return Promise.reject(
          cause instanceof Error ? cause : new Error('命令启动失败', { cause }),
        );
      }
    },
    close: (options) => {
      closed = true;
      for (const execution of executions)
        execution.requestClose(options?.force);
      closure ??= (async () => {
        const results = await Promise.all(
          executions.map((execution) => execution.cleanup()),
        );
        return scopeClosure(host, results);
      })();
      return closure;
    },
  };
}

export function createProcessScope(options: ProcessScopeOptions): ProcessScope {
  return createScope(options, processSystem);
}
