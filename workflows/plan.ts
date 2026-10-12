import type { Workflow, WorkflowInput, WorkspaceAccess } from 'sofa';
import { planningTarget, runPlanning } from './common/planning.js';
export { planningOptions as options } from './common/planning.js';

export function workspaceAccess(input: WorkflowInput): WorkspaceAccess {
  planningTarget(input, 'plan');
  return 'write';
}
const run: Workflow = async (ctx, input) => {
  if (!(await runPlanning(ctx, input, 'plan'))) return 2;
  return ctx.finish();
};
export default run;
