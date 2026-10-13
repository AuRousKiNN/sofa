import { watch } from 'node:fs';
import { access } from 'node:fs/promises';
import { dirname } from 'node:path';

/** 先注册监听再核对状态，避免 ready/continue 在监听安装前发生而丢失。 */
export async function fileReady(path: string): Promise<void> {
  const controller = new AbortController();
  let wake: () => void = () => {};
  const watcher = watch(dirname(path), { signal: controller.signal }, () =>
    wake(),
  );
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    wake();
  }, 10_000);
  try {
    for (;;) {
      const changed = new Promise<void>((resolve) => {
        wake = resolve;
      });
      try {
        await access(path);
        return;
      } catch (error) {
        if (!(
          error instanceof Error &&
          'code' in error &&
          error.code === 'ENOENT'
        ))
          throw error;
      }
      if (expired) throw new Error(`握手超时：${path}`);
      await changed;
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
    watcher.close();
  }
}
