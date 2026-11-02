// 只在系统接口控制真实 CLI 的启动、执行锁和发布时序。
// 拦截点按工件名定位，名字来自 history 的命名合同，改名即在此失配。
import fs from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import {
  executorLeasePrefix,
  executorLeaseSuffix,
  reportFileName,
  stateLockName,
} from '../../src/modules/history/artifacts.ts';

function escapeRegExp(text: string) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
const executorLeaseLock = new RegExp(
  `/${escapeRegExp(executorLeasePrefix)}[\\w-]+${escapeRegExp(executorLeaseSuffix)}$`,
);

function pause(path: string) {
  fs.writeFileSync(`${path}.ready`, String(process.pid));
  const deadline = Date.now() + 30000;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  while (!fs.existsSync(`${path}.release`)) {
    if (Date.now() > deadline) throw new Error('等待后台放行超时');
    Atomics.wait(wait, 0, 0, 20);
  }
}
const probe = process.env.SOFA_FIXTURE_BACKGROUND_PROBE;
if (process.argv[2] === 'show' && probe) {
  const open = fs.openSync;
  const close = fs.closeSync;
  let probeFd: number | undefined;
  let paused = false;
  fs.openSync = (...args: Parameters<typeof open>) => {
    const fd = open(...args);
    if (executorLeaseLock.test(String(args[0]))) probeFd = fd;
    return fd;
  };
  fs.closeSync = (fd) => {
    // 探测已经调用原生 tryLock，但尚未关闭句柄释放探测锁。
    if (!paused && fd === probeFd) {
      paused = true;
      pause(probe);
    }
    close(fd);
  };
}
const worker = /\/background-main\.(?:js|ts)$/.test(process.argv[1] ?? '');
if (worker && process.env.SOFA_FIXTURE_BACKGROUND_ENTRY_OUTCOME === 'throw')
  throw new Error('注入后台入口初始化异常');
if (worker && process.env.SOFA_FIXTURE_BACKGROUND_ENTRY_OUTCOME === 'kill')
  process.kill(process.pid, 'SIGKILL');
if (worker && process.env.SOFA_FIXTURE_BACKGROUND_ENTRY_OUTCOME === 'quiet')
  process.exit(0);
const entry = process.env.SOFA_FIXTURE_BACKGROUND_ENTRY;
if (worker && entry) pause(entry);
const autoRequest = process.env.SOFA_FIXTURE_AUTO_RETRO_REQUEST;
if (['build', 'resume'].includes(process.argv[2] ?? '') && autoRequest) {
  const lstat = fs.lstatSync;
  let paused = false;
  Object.defineProperty(fs, 'lstatSync', {
    value: (...args: Parameters<typeof lstat>) => {
      if (!paused && String(args[0]).endsWith('/retro')) {
        paused = true;
        // 尚未取得认领事务，允许手动请求先完成认领和执行。
        pause(autoRequest);
      }
      return lstat(...args);
    },
  });
}
const startupError = process.env.SOFA_FIXTURE_BACKGROUND_STARTUP_ERROR;
if (/\/supervisor\.(?:js|ts)$/.test(process.argv[1] ?? '') && startupError) {
  const open = fs.openSync;
  let paused = false;
  fs.openSync = (...args: Parameters<typeof open>) => {
    if (!paused && String(args[0]).endsWith(`/${stateLockName}`)) {
      paused = true;
      // 入口加载失败且执行锁已释放，暂停监护者送达启动错误。
      pause(startupError);
    }
    return open(...args);
  };
  process.on('exit', () =>
    fs.writeFileSync(`${startupError}.done`, '错误已送达'),
  );
}
const mutation = process.env.SOFA_FIXTURE_BACKGROUND_MUTATION;
if (worker && mutation) {
  process.on('exit', () => fs.writeFileSync(`${mutation}.done`, '执行者退出'));
  const open = fs.openSync;
  let paused = false;
  fs.openSync = (...args: Parameters<typeof open>) => {
    if (!paused && String(args[0]).endsWith(`/${stateLockName}`)) {
      paused = true;
      // 模拟执行已结束、结果或错误的通知迟到；不再持有执行锁。
      fs.closeSync(3);
      pause(mutation);
    }
    return open(...args);
  };
}
const publication = process.env.SOFA_FIXTURE_BACKGROUND_PUBLICATION;
if (worker && publication) {
  const link = fs.linkSync;
  fs.linkSync = (source, target) => {
    if (String(target).endsWith(`/${reportFileName}`)) pause(publication);
    link(source, target);
  };
}
// 既有手动补跑场景显式模拟自动交接前的存储失败，保留无记录的初始状态。
// 自动交接验收场景启用真实认领和后台进程。
if (
  ['build', 'resume'].includes(process.argv[2] ?? '') &&
  process.env.SOFA_FIXTURE_AUTO_RETRO === 'skip'
) {
  const open = fs.openSync;
  fs.openSync = (...args: Parameters<typeof open>) => {
    if (String(args[0]).endsWith(`/retro/${stateLockName}`))
      throw new Error('注入自动交接前存储不可用');
    return open(...args);
  };
}
if (
  ['retro', 'build', 'resume'].includes(process.argv[2] ?? '') &&
  (process.env.SOFA_FIXTURE_BACKGROUND_SPAWN ||
    process.env.SOFA_FIXTURE_BACKGROUND_MISSING)
) {
  const spawn = childProcess.spawn;
  Object.defineProperty(childProcess, 'spawn', {
    value: (...args: Parameters<typeof spawn>) => {
      const workerIndex =
        args[1]?.findIndex((arg) =>
          /\/background-main\.(?:js|ts)$/.test(String(arg)),
        ) ?? -1;
      if (workerIndex >= 0) {
        if (process.env.SOFA_FIXTURE_BACKGROUND_SPAWN)
          throw new Error('注入后台进程启动失败');
        // 仍创建真实 Node 子进程，让 Node 自己报告缺失入口。
        const changed = [...args[1]];
        changed[workerIndex] += '.missing.js';
        return spawn(args[0], changed, args[2]);
      }
      return spawn(...args);
    },
  });
}
syncBuiltinESMExports();
