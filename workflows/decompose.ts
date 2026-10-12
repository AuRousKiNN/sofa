import type { Workflow, WorkflowInput, WorkspaceAccess } from 'sofa';
import {
  decompositionTarget,
  runDecomposition,
} from './common/decomposition.js';
export { decompositionOptions as options } from './common/decomposition.js';

export function workspaceAccess(input: WorkflowInput): WorkspaceAccess {
  decompositionTarget(input);
  return 'write';
}
const run: Workflow = async (ctx, input) => {
  await runDecomposition(ctx, decompositionTarget(input));
  return ctx.finish();
};
export default run;
