import { homedir } from 'node:os';
import { join } from 'node:path';
import { createConfiguration } from './modules/configuration/index.js';
import { openDatabase } from './modules/storage/index.js';

/** 全局配置不依赖 Git 或项目；操作结束、异常时均关闭本次连接。 */
export function withGlobalConfiguration<T>(
  action: (configuration: ReturnType<typeof createConfiguration>) => T,
): T {
  const database = openDatabase({
    scope: 'global',
    path: join(homedir(), '.sofa', 'sofa.db'),
  });
  try {
    return action(createConfiguration({ globalDatabase: database }));
  } finally {
    database.close();
  }
}
