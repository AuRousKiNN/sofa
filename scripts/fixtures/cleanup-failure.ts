// 在真实 CLI 进程的系统资源接口注入最终收尾错误，不替换内部 Module。
// 收尾工件名来自 history 的命名合同，改名即在此失配。
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { completionFilePrefix } from '../../src/modules/history/artifacts.ts';

function completionFile(path: fs.PathLike) {
  const escaped = completionFilePrefix.replaceAll(
    /[.*+?^${}()|[\]\\]/g,
    '\\$&',
  );
  return new RegExp(`/${escaped}(?:\\.[\\w-]+)?\\.json$`).test(String(path));
}

function pauseUntilReleased(path: string) {
  fs.writeFileSync(`${path}.ready`, '等待放行');
  const deadline = Date.now() + 30000;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  while (!fs.existsSync(`${path}.release`)) {
    if (Date.now() > deadline) throw new Error('等待进程放行超时');
    Atomics.wait(wait, 0, 0, 20);
  }
}

const retroPause = process.env.SOFA_FIXTURE_RETRO_PAUSE;
if (process.argv[2] === 'retro' && retroPause) {
  const lstat = fs.lstatSync;
  let paused = false;
  Object.defineProperty(fs, 'lstatSync', {
    value: (...args: Parameters<typeof lstat>) => {
      if (!paused && String(args[0]).endsWith('/retro')) {
        paused = true;
        pauseUntilReleased(retroPause);
      }
      return lstat(...args);
    },
  });
  syncBuiltinESMExports();
}

const resumePause = process.env.SOFA_FIXTURE_RESUME_PAUSE;
if (process.argv[2] === 'resume' && resumePause) {
  const mkdir = fs.mkdirSync;
  fs.mkdirSync = (...args: Parameters<typeof mkdir>) => {
    if (/\/runs\/[\w-]+$/.test(String(args[0])))
      pauseUntilReleased(resumePause);
    return mkdir(...args);
  };
  syncBuiltinESMExports();
}

if (['build', 'resume'].includes(process.argv[2] ?? '')) {
  if (process.env.SOFA_FIXTURE_CLEANUP_FAILURE === 'database') {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- 保留原生方法，包装后通过 call 传回实际数据库作为 this。
    const close = DatabaseSync.prototype.close;
    DatabaseSync.prototype.close = function () {
      const database = this.prepare('PRAGMA database_list').get();
      close.call(this);
      if (String(database?.file).endsWith('/.sofa/sofa.db'))
        throw new Error('注入数据库关闭失败');
    };
  }
  if (process.env.SOFA_FIXTURE_CLEANUP_FAILURE === 'lock') {
    const open = fs.openSync;
    const close = fs.closeSync;
    let lock: number | undefined;
    fs.openSync = (...args: Parameters<typeof open>) => {
      const fd = open(...args);
      if (String(args[0]).endsWith('.lock')) lock = fd;
      return fd;
    };
    fs.closeSync = (fd) => {
      close(fd);
      if (fd === lock) {
        lock = undefined;
        throw new Error('注入锁释放失败');
      }
    };
    syncBuiltinESMExports();
  }
  if (process.env.SOFA_FIXTURE_CLEANUP_FAILURE === 'completion') {
    const rename = fs.renameSync;
    fs.renameSync = (source, target) => {
      if (completionFile(target)) throw new Error('注入收尾记录发布失败');
      rename(source, target);
    };
    syncBuiltinESMExports();
  }
  const pause = process.env.SOFA_FIXTURE_COMPLETION_PAUSE;
  if (pause) {
    const rename = fs.renameSync;
    fs.renameSync = (source, target) => {
      if (completionFile(target)) {
        pauseUntilReleased(pause);
      }
      rename(source, target);
    };
    syncBuiltinESMExports();
  }
}
