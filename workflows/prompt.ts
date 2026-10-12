import type {
  Workflow,
  WorkflowInput,
  WorkflowOptionRegistrar,
  WorkspaceAccess,
} from 'sofa';
import { promptRole, runRole } from './common/roles.js';

export function options(flags: WorkflowOptionRegistrar): void {
  flags.option(
    '--agent <角色>',
    'builder（默认）、scout、reviewer 或 decomposer',
    undefined,
    'builder',
  );
}
export function workspaceAccess(input: WorkflowInput): WorkspaceAccess {
  const role = promptRole(input);
  return role === 'scout' || role === 'reviewer' ? 'read' : 'write';
}
const run: Workflow = async (ctx, input) =>
  runRole(ctx, input, promptRole(input), 'prompt');
export default run;
