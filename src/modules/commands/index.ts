import { spawn } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';

import type { CommandScope, CommandResult } from './types.js';
export type {
  CommandInput,
  CommandInteraction,
  CommandResult,
  CommandScope,
} from './types.js';
export {
  commitFiles,
  readHead,
  readChanges,
  resolveReviewBase,
  isCommitAncestor,
} from './git.js';
export type { CommitResult } from './git.js';

/** 只持有当前执行的子进程；直接退出与输出关闭分别观察。 */
export function createCommandScope(signal: AbortSignal): CommandScope {
  const active = new Set<{ stop(): void; done: Promise<CommandResult> }>();
  const cleanupErrors: string[] = [];
  let closed = false;
  return {
    async execute(input, logs, interaction) {
      if (closed) throw new Error('命令执行范围已经关闭');
      signal.throwIfAborted();
      const stdout = openSync(logs.stdout, 'wx', 0o600);
      let stderr: number;
      try {
        stderr = openSync(logs.stderr, 'wx', 0o600);
      } catch (cause) {
        try {
          closeSync(stdout);
        } catch (cleanup) {
          throw new AggregateError([cause, cleanup], '打开日志及关闭句柄失败', {
            cause: cleanup,
          });
        }
        throw cause;
      }
      let stop = () => {};
      const done = new Promise<CommandResult>((resolve) => {
        const result: CommandResult = {
          status: 'failed',
          pid: null,
          exitCode: null,
          signal: null,
          error: null,
          cleanupErrors: [],
          outputComplete: false,
          exitObserved: false,
        };
        const timers: ReturnType<typeof setTimeout>[] = [];
        let settled = false,
          stopping = false;
        let child: ReturnType<typeof spawn> | undefined;
        function finish() {
          if (settled) return;
          settled = true;
          for (const timer of timers) clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
          child?.stdin?.destroy();
          child?.stdout?.destroy();
          child?.stderr?.destroy();
          child?.unref();
          for (const fd of [stdout, stderr]) {
            try {
              closeSync(fd);
            } catch (cause) {
              result.cleanupErrors.push(String(cause));
            }
          }
          cleanupErrors.push(...result.cleanupErrors);
          try {
            interaction?.closed(result);
          } catch (cause) {
            result.cleanupErrors.push(`协议收尾回调失败：${String(cause)}`);
            cleanupErrors.push(String(cause));
          }
          resolve(result);
        }
        function terminate(kind: 'SIGTERM' | 'SIGKILL') {
          if (!child?.pid) return;
          try {
            process.kill(-child.pid, kind);
          } catch (cause) {
            if (!(
              cause instanceof Error &&
              'code' in cause &&
              cause.code === 'ESRCH'
            ))
              result.cleanupErrors.push(`发送 ${kind} 失败：${String(cause)}`);
          }
        }
        function requestStop() {
          if (stopping || settled) return;
          stopping = true;
          for (const timer of timers) clearTimeout(timer);
          terminate('SIGTERM');
          timers.push(setTimeout(() => terminate('SIGKILL'), 1000));
          timers.push(
            setTimeout(() => {
              if (!result.exitObserved)
                result.cleanupErrors.push('期限内未确认直接子进程退出');
              if (!result.outputComplete)
                result.cleanupErrors.push('期限内未确认输出关闭，已截断等待');
              finish();
            }, 2000),
          );
        }
        function cancel() {
          if (settled) return;
          result.status = 'cancelled';
          result.error ??= '当前执行已取消';
          requestStop();
        }
        stop = cancel;
        try {
          child = spawn(input.command, [...input.args], {
            cwd: input.cwd,
            env: { ...process.env, ...input.env },
            detached: true,
            stdio: [interaction ? 'pipe' : 'ignore', 'pipe', 'pipe'],
          });
          result.pid = child.pid ?? null;
          child.once('error', (cause) => {
            if (settled) return;
            result.error = String(cause);
            result.status = 'failed';
            requestStop();
          });
          child.once('exit', (code, exitSignal) => {
            if (settled) return;
            result.exitObserved = true;
            result.exitCode = code;
            result.signal = exitSignal;
            if (!result.error) {
              result.status = exitSignal ? 'failed' : 'exited';
              if (exitSignal) result.error = `命令被信号 ${exitSignal} 终止`;
            }
            // 后代持有输出管道时正常 close 可能永不到达，有限收尾。
            timers.push(
              setTimeout(() => {
                if (!settled) {
                  result.error ??= '直接子进程退出后输出未关闭';
                  if (result.status !== 'cancelled') result.status = 'failed';
                  requestStop();
                }
              }, 1000),
            );
          });
          child.once('close', () => {
            if (settled) return;
            result.outputComplete = true;
            finish();
          });
          function output(fd: number, data: Buffer) {
            if (settled) return;
            try {
              let offset = 0;
              while (offset < data.length)
                offset += writeSync(fd, data, offset, data.length - offset);
            } catch (cause) {
              result.error ??= `写入命令日志失败：${String(cause)}`;
              result.status = 'failed';
              requestStop();
            }
          }
          child.stdout?.on('data', (data: Buffer) => {
            output(stdout, data);
            if (!settled && !stopping) {
              try {
                interaction?.output(data);
              } catch (cause) {
                result.error ??= String(cause);
                requestStop();
              }
            }
          });
          child.stdin?.on('error', (cause) => {
            if (settled) return;
            result.error ??= String(cause);
            requestStop();
          });
          interaction?.start(
            (message) => {
              child?.stdin?.write(message);
            },
            () => {
              child?.stdin?.end();
              timers.push(setTimeout(requestStop, 1000));
            },
          );
          child.stderr?.on('data', (data: Buffer) => output(stderr, data));
          child.stdout?.on('error', (cause) => {
            if (settled) return;
            result.error ??= String(cause);
            requestStop();
          });
          child.stderr?.on('error', (cause) => {
            if (settled) return;
            result.error ??= String(cause);
            requestStop();
          });
          signal.addEventListener('abort', cancel, { once: true });
          if (signal.aborted) cancel();
          if (input.timeoutMs !== undefined)
            timers.push(
              setTimeout(() => {
                result.error ??= `命令超过 ${input.timeoutMs}ms`;
                result.status = 'failed';
                requestStop();
              }, input.timeoutMs),
            );
        } catch (cause) {
          result.error = String(cause);
          if (child?.pid) requestStop();
          else finish();
        }
      });
      const entry = { stop: () => stop(), done };
      active.add(entry);
      try {
        return await done;
      } finally {
        active.delete(entry);
      }
    },
    async close() {
      closed = true;
      for (const entry of active) entry.stop();
      await Promise.all([...active].map((entry) => entry.done));
      return [...cleanupErrors];
    },
  };
}
