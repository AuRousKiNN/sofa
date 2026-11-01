// 在真实 CLI 进程的系统资源接口注入最终收尾错误，不替换内部 Module。
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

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
      if (String(target).endsWith('/host-completed.json'))
        throw new Error('注入收尾记录发布失败');
      rename(source, target);
    };
    syncBuiltinESMExports();
  }
}
