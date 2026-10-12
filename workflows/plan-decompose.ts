import type { Workflow, WorkflowInput, WorkspaceAccess } from 'sofa';
import { planningTarget, runPlanning } from './common/planning.js';
import { runDecomposition } from './common/decomposition.js';
export { planningOptions as options } from './common/planning.js';

export function workspaceAccess(input: WorkflowInput): WorkspaceAccess {
  planningTarget(input, 'plan-decompose');
  return 'write';
}
const run: Workflow = async (ctx, input) => {
  const planned = await runPlanning(ctx, input, 'plan-decompose');
  if (!planned) return 2;
  await runDecomposition(ctx, { spec: planned.specPath });
  return ctx.finish();
};
export default run;
