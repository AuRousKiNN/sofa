import { executeRetro } from './modules/retro/index.js';
const [dataRoot, runId, role, claimId] = process.argv.slice(2);
if (!dataRoot || !runId || role !== 'retro' || !claimId)
  throw new Error('后台角色执行参数无效');
await executeRetro({ dataRoot, runId, claimId });
