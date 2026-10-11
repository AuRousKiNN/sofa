import { RunCancellationError } from '../runs/index.js';

interface TerminalInterrupts {
  readonly signal: AbortSignal;
  readonly forceSignal: AbortSignal;
  exitCode(): 130 | 143 | null;
}

/** 监听器仅属于本次 run；执行、查询和呈现完成后释放，不保留跨运行回调。 */
export async function withTerminalInterrupts(
  action: (interrupts: TerminalInterrupts) => number | Promise<number>,
): Promise<number> {
  const cancellation = new AbortController();
  const escalation = new AbortController();
  let interrupted: 'SIGINT' | 'SIGTERM' | undefined;
  const code = () =>
    interrupted === undefined ? null : interrupted === 'SIGTERM' ? 143 : 130;
  function receive(signal: 'SIGINT' | 'SIGTERM') {
    if (!interrupted) {
      interrupted = signal;
      console.error(
        `收到 ${signal}，请求取消并等待本次收尾；再次中断将立即升级终止。`,
      );
      cancellation.abort(new Error(`终端 ${signal} 请求取消`));
    } else if (!escalation.signal.aborted) {
      console.error(`再次收到 ${signal}，立即升级终止本次受管进程。`);
      escalation.abort(new Error(`终端 ${signal} 请求升级终止`));
    }
  }
  const sigint = () => receive('SIGINT');
  const sigterm = () => receive('SIGTERM');
  process.on('SIGINT', sigint);
  process.on('SIGTERM', sigterm);
  try {
    return await action({
      signal: cancellation.signal,
      forceSignal: escalation.signal,
      exitCode: code,
    });
  } catch (cause) {
    // 准入前取消没有运行结果；包含额外收尾失败的异常仍交给 CLI 报错。
    if (
      cancellation.signal.aborted &&
      (cause === cancellation.signal.reason ||
        cause instanceof RunCancellationError)
    ) {
      console.error(cause);
      return code() ?? 1;
    }
    throw cause;
  } finally {
    process.removeListener('SIGINT', sigint);
    process.removeListener('SIGTERM', sigterm);
  }
}
