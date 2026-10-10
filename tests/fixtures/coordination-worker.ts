import { once } from 'node:events';
import { createProcessScope } from '../../src/modules/processes/index.js';
import { openDatabase } from '../../src/modules/storage/index.js';
import {
  acquireResources,
  releaseResources,
} from '../../src/modules/coordination/index.js';

const [path, runId, projectId, access, ...paths] = process.argv.slice(2);
if (
  !path ||
  !runId ||
  !projectId ||
  (access !== 'read' && access !== 'write')
) {
  throw new TypeError('协调测试子进程参数不完整');
}
function send(message: unknown): void {
  if (!process.send) throw new Error('协调测试要求 IPC 通道');
  process.send(message);
}
async function command(expected: string): Promise<void> {
  const received: unknown = (await once(process, 'message'))[0];
  if (received !== expected) throw new Error(`测试命令应为 ${expected}`);
}
const database = openDatabase({ scope: 'global', path, busyTimeoutMs: 2000 });
const scope = createProcessScope({ database, runId });
try {
  send({ status: 'ready' });
  await command('start');
  const result = acquireResources(database, {
    host: scope.host,
    resources: paths.map((path) => ({
      resource: { kind: 'workspace', projectId, path },
      access,
    })),
  });
  send(result);
  await command('finish');
  const closure = await scope.close();
  send(releaseResources(database, { host: scope.host, closure }));
} finally {
  await scope.close({ force: true });
  database.close();
  process.disconnect();
}
