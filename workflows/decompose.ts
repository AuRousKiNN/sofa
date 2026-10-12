import { readFile } from 'node:fs/promises';
import type {
  DecompositionTarget,
  Workflow,
  WorkflowInput,
  WorkflowOptionRegistrar,
  WorkspaceAccess,
} from 'sofa';
import { roleOutput } from './common/role-output.js';
export function options(flags: WorkflowOptionRegistrar): void {
  flags.option('--spec <路径>', '拆分已有 specs/<spec_key>/spec.md');
}
function decompositionTarget(input: WorkflowInput): DecompositionTarget {
  const spec = input.options.spec;
  if (
    input.positionals.length ||
    Object.keys(input.options).some((key) => key !== 'spec') ||
    typeof spec !== 'string' ||
    !/^specs\/[A-Za-z0-9][A-Za-z0-9._-]*\/spec\.md$/.test(spec)
  )
    throw new Error('decompose 需要且只接受 --spec specs/<spec_key>/spec.md');
  return { spec };
}
export function workspaceAccess(input: WorkflowInput): WorkspaceAccess {
  decompositionTarget(input);
  return 'write';
}
const run: Workflow = async (ctx, input) => {
  const target = decompositionTarget(input);
  const contract = roleOutput('decomposer');
  const instructions = await readFile(
    new URL('./prompts/decomposer.md', import.meta.url),
    'utf8',
  );
  await ctx.phase(
    {
      name: 'decompose',
      kind: 'agent',
      owner: 'decomposer',
      description: '绑定只读规格，拆分任务并核对依赖、登记概览与索引',
    },
    async (phase) => {
      const output = await phase.call({
        prompt: '读取完整绑定规格，形成或修订可独立实施的任务集合。',
        developerInstructions: instructions,
        outputSchema: contract.schema,
        validate: contract.validate,
        decompositionTarget: target,
      });
      phase.log({
        status: output.status,
        summary: output.summary,
        artifacts: output.artifacts.map((artifact) => artifact.path),
      });
      return output;
    },
  );
  return ctx.finish();
};
export default run;
