import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tryLock } from 'fs-native-extensions';
export class CheckoutBusyError extends Error {}
/** 调用者 finally 关闭句柄；锁载体永不删除。 */
export function acquireCheckout(
  checkout: string,
  dataRoot: string,
): () => void {
  const actual = realpathSync(checkout);
  const directory = join(dataRoot, 'locks');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const key = createHash('sha256').update(actual).digest('hex');
  const fd = openSync(join(directory, `${key}.lock`), 'a+', 0o600);
  try {
    if (!tryLock(fd))
      throw new CheckoutBusyError(`checkout 正被使用：${actual}`);
  } catch (cause) {
    try {
      closeSync(fd);
    } catch (cleanup) {
      throw new AggregateError([cause, cleanup], '申请与释放 checkout 锁失败', {
        cause: cleanup,
      });
    }
    throw cause;
  }
  let closed = false;
  return () => {
    if (!closed) {
      closeSync(fd);
      closed = true;
    }
  };
}
