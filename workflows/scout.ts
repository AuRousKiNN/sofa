import type { Workflow, WorkspaceAccess } from 'sofa';
import { runRole } from './common/roles.js';

export function workspaceAccess(): WorkspaceAccess {
  return 'read';
}
const run: Workflow = async (ctx, input) => {
  if (Object.keys(input.options).length) {
    ctx.log({ error: 'scout 不接受业务选项' });
    return 2;
  }
  return runRole(ctx, input, 'scout', 'scout');
};
export default run;
