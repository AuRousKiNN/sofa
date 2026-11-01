import { spawn } from 'node:child_process';
import { closeSync } from 'node:fs';
import { openBackgroundStore, errorDetails } from '../history/index.js';

// 独立于请求进程等待后台入口退出，捕获模块加载及未处理异常。
const [worker, dataRoot, runId, role, claimId] = process.argv.slice(2);
if (!worker || !dataRoot || !runId || !role || !claimId)
  throw new Error('后台监护参数无效');
const store = openBackgroundStore(dataRoot, runId, role);
let ownsLease = true;
try {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [...process.execArgv, worker, dataRoot, runId, role, claimId],
      { cwd: dataRoot, stdio: ['ignore', 'ignore', 'pipe', 3] },
    );
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (data: string) => {
      stderr = (stderr + data).slice(-64 * 1024);
    });
    child.once('spawn', () => {
      // 执行锁由 worker 继续持有；监护者不冒充执行者存活。
      closeSync(3);
      ownsLease = false;
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== null && code !== 0)
        reject(
          new Error(
            `后台入口退出码 ${code}${stderr.trim() ? `：${stderr.trim()}` : ''}`,
          ),
        );
      else resolve();
    });
  });
} catch (cause) {
  // 旧认领的迟到错误及正式报告仍受同一原子写入规则保护。
  store.fail(claimId, `后台启动失败：${errorDetails(cause)}`);
} finally {
  if (ownsLease) closeSync(3);
}
