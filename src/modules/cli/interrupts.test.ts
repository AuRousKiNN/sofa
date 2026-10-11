import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withTerminalInterrupts } from './interrupts.js';

await test('终端监听归本次操作，首次取消、第二次升级，完成及异常后恢复原监听器', async () => {
  const before = {
    int: process.listeners('SIGINT'),
    term: process.listeners('SIGTERM'),
  };
  let previous: AbortSignal | undefined;
  for (const interrupted of [false, true]) {
    const result = await withTerminalInterrupts((signals) => {
      assert.equal(signals.signal.aborted, false);
      assert.equal(signals.forceSignal.aborted, false);
      assert.equal(signals.exitCode(), null);
      if (!interrupted) {
        previous = signals.signal;
        return 0;
      }
      process.emit('SIGTERM');
      assert.equal(signals.signal.aborted, true);
      assert.equal(signals.forceSignal.aborted, false);
      assert.equal(signals.exitCode(), 143);
      assert.equal(previous?.aborted, false);
      process.emit('SIGINT');
      assert.equal(signals.forceSignal.aborted, true);
      assert.equal(signals.exitCode(), 143);
      return signals.exitCode() ?? 1;
    });
    assert.equal(result, interrupted ? 143 : 0);
    assert.deepEqual(process.listeners('SIGINT'), before.int);
    assert.deepEqual(process.listeners('SIGTERM'), before.term);
  }
  const error = new Error('原始异常');
  await assert.rejects(
    withTerminalInterrupts(() => {
      throw error;
    }),
    error,
  );
  assert.deepEqual(process.listeners('SIGINT'), before.int);
  assert.deepEqual(process.listeners('SIGTERM'), before.term);
});

await test('准入前信号请求可映射中断，独立收尾失败保留异常', async () => {
  assert.equal(
    await withTerminalInterrupts((signals) => {
      process.emit('SIGINT');
      signals.signal.throwIfAborted();
      return 0;
    }),
    130,
  );
  const cleanup = new Error('独立收尾失败');
  await assert.rejects(
    withTerminalInterrupts((signals) => {
      process.emit('SIGINT');
      throw new AggregateError(
        [signals.signal.reason, cleanup],
        '取消及收尾失败',
      );
    }),
    AggregateError,
  );
});
