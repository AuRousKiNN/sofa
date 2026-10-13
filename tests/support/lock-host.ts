import { createInterface } from 'node:readline';
import { openDatabase } from '../../src/modules/storage/index.js';
import { createProcessScope } from '../../src/modules/processes/index.js';
import {
  acquireResources,
  releaseResources,
} from '../../src/modules/coordination/index.js';

const [path, workspace, runId, mode] = process.argv.slice(2);
if (!path || !workspace || !runId) throw new Error('缺少宿主参数');
const db = openDatabase({ path, scope: 'global' });
const scope = createProcessScope({ database: db, runId });
try {
  const result = acquireResources(db, {
    host: scope.host,
    resources: [
      {
        resource: {
          kind: 'workspace',
          projectId: 'fixture-project',
          path: workspace,
        },
        access: 'read',
      },
    ],
  });
  console.log(result.status);
  if (result.status === 'acquired' && mode === 'hold') {
    for await (const line of createInterface({ input: process.stdin })) {
      if (line === 'release') break;
    }
  }
} finally {
  await scope.close();
  releaseResources(db, { host: scope.host });
  db.close();
}
