import { once } from 'node:events';
import { createProcessScope } from '../../src/modules/processes/index.js';
import { openDatabase } from '../../src/modules/storage/index.js';
import { startRun, finishRun } from '../../src/modules/runs/index.js';

const [path, runId, projectId, workspacePath, access, mode] =
  process.argv.slice(2);
if (
  !path ||
  !runId ||
  !projectId ||
  !workspacePath ||
  (access !== 'read' && access !== 'write') ||
  (mode !== 'create' && mode !== 'reuse')
)
  throw new TypeError('运行测试子进程参数不完整');
function send(message: unknown): void {
  if (!process.send) throw new Error('运行测试要求 IPC 通道');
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
  const result = startRun(database, {
    host: scope.host,
    projectId,
    workspacePath,
    workspaceAccess: access,
    workflow: 'global:quality',
    mode,
  });
  send(result);
  await command('finish');
  const closure = await scope.close();
  send(
    result.status === 'started'
      ? finishRun(database, {
          host: scope.host,
          closure,
          outcome: { status: 'success', reason: null },
        })
      : { status: 'skipped' },
  );
} finally {
  await scope.close({ force: true });
  database.close();
  process.disconnect();
}
