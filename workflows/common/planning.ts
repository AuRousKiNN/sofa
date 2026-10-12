import { readFile } from 'node:fs/promises';
import type {
  PlanningTarget,
  RunContext,
  WorkflowInput,
  WorkflowOptionRegistrar,
} from 'sofa';
import { readRequestBinding } from './request.js';
import { roleOutput } from './role-output.js';
import type { PlanOutput } from './role-output.js';

export function planningOptions(flags: WorkflowOptionRegistrar): void {
  flags.option('--spec-dir <目录>', '新建 specs/<spec_key> 规格目录');
  flags.option('--spec <路径>', '修订 specs/<spec_key>/spec.md');
}
export function planningTarget(
  input: WorkflowInput,
  workflow: string,
): PlanningTarget {
  const { specDir, spec } = input.options;
  if (
    Object.keys(input.options).some(
      (name) => name !== 'specDir' && name !== 'spec',
    ) ||
    (specDir !== undefined) === (spec !== undefined)
  )
    throw new Error(`${workflow} 必须且只能指定 --spec-dir 或 --spec`);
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
export async function runPlanning(
  ctx: RunContext,
  input: WorkflowInput,
  workflow: string,
): Promise<PlanOutput | null> {
  const target = planningTarget(input, workflow);
  let request: Awaited<ReturnType<typeof readRequestBinding>>;
  try {
    request = await readRequestBinding(
      { ...input, options: {} },
      ctx.startupDirectory,
      workflow,
    );
  } catch (cause) {
    ctx.log({ error: cause instanceof Error ? cause.message : String(cause) });
    return null;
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
    new URL('../prompts/planner.md', import.meta.url),
    'utf8',
  );
  return ctx.phase(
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
}
