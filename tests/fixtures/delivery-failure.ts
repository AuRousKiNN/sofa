/** 正式 CLI 的文件/记录中断注入；SQLite、Git、受管模型协议及业务代码使用真实环境。 */
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const mode = process.env.SOFA_TEST_DELIVERY_FAILURE;
const rename = promises.rename;
promises.rename = async (from, to) => {
  const path = String(to);
  if (
    (mode === 'index' && path.endsWith('/specs/README.md')) ||
    (mode === 'handoff' && /\/handoff\/executions\//.test(path))
  )
    throw new Error(`注入交付 ${mode} 写入故障`);
  return rename(from, to);
};
syncBuiltinESMExports();
await import('../../src/main.js');
