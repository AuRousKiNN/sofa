import { readFile } from 'node:fs/promises';
import type {
  PlanningTarget,
  Workflow,
  WorkflowInput,
  WorkflowOptionRegistrar,
  WorkspaceAccess,
} from 'sofa';
import { readRequestBinding } from './common/request.js';
import { roleOutput } from './common/role-output.js';

export function options(flags: WorkflowOptionRegistrar): void {
  flags.option('--spec-dir <目录>', '新建 specs/<spec_key> 规格目录');
  flags.option('--spec <路径>', '修订 specs/<spec_key>/spec.md');
}
function planningTarget(input: WorkflowInput): PlanningTarget {
  const { specDir, spec } = input.options;
  if (
    Object.keys(input.options).some(
      (name) => name !== 'specDir' && name !== 'spec',
    ) ||
    (specDir !== undefined) === (spec !== undefined)
  )
    throw new Error('plan 必须且只能指定 --spec-dir 或 --spec');
  if (specDir !== undefined) {
    if (
      typeof specDir !== 'string' ||
      !/^specs\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(specDir)
    )
      throw new Error('--spec-dir 必须使用 specs/<spec_key>');
    return { specDir };
  }
  if (
    typeof spec !== 'string' ||
    !/^specs\/[A-Za-z0-9][A-Za-z0-9._-]*\/spec\.md$/.test(spec)
  )
    throw new Error('--spec 必须使用 specs/<spec_key>/spec.md');
  return { spec };
}
export function workspaceAccess(input: WorkflowInput): WorkspaceAccess {
  planningTarget(input);
  return 'write';
}
const run: Workflow = async (ctx, input) => {
  const target = planningTarget(input);
  let request: Awaited<ReturnType<typeof readRequestBinding>>;
  try {
    request = await readRequestBinding(
      { ...input, options: {} },
      ctx.startupDirectory,
      'plan',
    );
  } catch (cause) {
    ctx.log({ error: cause instanceof Error ? cause.message : String(cause) });
    return 2;
  }
  await ctx.phase(
    {
      name: 'request',
      kind: 'engineer',
      owner: 'engineer',
      description: '记录工程师请求及固定规格目标',
    },
    (phase) => {
      phase.log({ input: request.request, target });
      return Promise.resolve();
    },
  );
  const contract = roleOutput('planner');
  const instructions = await readFile(
    new URL('./prompts/planner.md', import.meta.url),
    'utf8',
  );
  await ctx.phase(
    {
      name: 'plan',
      kind: 'agent',
      owner: 'planner',
      description: '形成或修订规格，核对工件并登记概览及索引',
    },
    async (phase) => {
      const output = await phase.call({
        prompt: request.request,
        developerInstructions: instructions,
        outputSchema: contract.schema,
        validate: contract.validate,
        planningTarget: target,
        readonlyPaths: request.filePath ? [request.filePath] : [],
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
