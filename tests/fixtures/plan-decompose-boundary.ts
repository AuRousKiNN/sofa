/** 仅测试：在真实 planner 阶段完成后、读取拆分提示词时暂停，等待真实 SIGINT。
 * 参与者为 CLI 与测试进程；保护已登记规划不因交界取消改写，也不启动下游角色。
 */
import promises from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const ready = process.env.SOFA_TEST_BOUNDARY_READY;
if (!ready) throw new Error('缺少阶段交界同步文件');
const readyPath = ready;
const readFile = promises.readFile;
async function readAtBoundary(...args: Parameters<typeof promises.readFile>) {
  if (
    args[0] instanceof URL &&
    args[0].pathname.endsWith('/prompts/decomposer.md')
  ) {
    const keepAlive = setInterval(() => undefined, 1000);
    try {
      await new Promise<void>((resolve) => {
        process.once('SIGINT', () => resolve());
        writeFileSync(readyPath, '规划已完成，等待取消');
      });
    } finally {
      clearInterval(keepAlive);
    }
  }
  return readFile(...args);
}
// 所有重载原样转交原 readFile；仅在拆分提示词读取前增加明确同步点。
promises.readFile = readAtBoundary as typeof promises.readFile;
syncBuiltinESMExports();
await import('../../src/main.js');
