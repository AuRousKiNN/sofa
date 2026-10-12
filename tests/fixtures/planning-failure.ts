/** 仅在测试子进程中制造登记或文档发布故障，业务 CLI 与真实 SQLite 不替换。 */
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const mode = process.env.SOFA_TEST_PLANNING_FAILURE;
if (mode === 'register' || mode === 'conflict') {
  // 原方法依赖调用的连接；包装后通过 .call 显式保留该 this。
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (sql: string) {
    if (/^insert into ["`]?specification_publications/i.test(sql)) {
      if (mode === 'register') throw new Error('注入规格登记故障');
      writeFileSync(join(process.cwd(), 'specs/README.md'), '人工并发修改索引');
    }
    return prepare.call(this, sql);
  };
} else {
  const rename = promises.rename;
  promises.rename = async (from, to) => {
    const path = String(to);
    if (
      (mode === 'overview' && /specs\/[^/]+\/README\.md$/.test(path)) ||
      (mode === 'index' && path.endsWith('/specs/README.md'))
    )
      throw new Error(`注入 ${mode} 文档写入故障`);
    return rename(from, to);
  };
  syncBuiltinESMExports();
}
await import('../../src/main.js');
