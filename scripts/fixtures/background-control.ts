// 只在系统接口控制真实 CLI 的启动、执行锁和发布时序。
import fs from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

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
    if (/\/\.executor\.[\w-]+\.lock$/.test(String(args[0]))) probeFd = fd;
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
const mutation = process.env.SOFA_FIXTURE_BACKGROUND_MUTATION;
if (worker && mutation) {
  process.on('exit', () => fs.writeFileSync(`${mutation}.done`, '执行者退出'));
  const open = fs.openSync;
  let paused = false;
  fs.openSync = (...args: Parameters<typeof open>) => {
    if (!paused && String(args[0]).endsWith('/.state.lock')) {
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
    if (String(target).endsWith('/report.json')) pause(publication);
    link(source, target);
  };
}
if (
  process.argv[2] === 'retro' &&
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
