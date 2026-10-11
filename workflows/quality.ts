import type { Workflow, WorkspaceAccess } from 'sofa';
import { readRequest } from './common/request.js';

export function workspaceAccess(): WorkspaceAccess {
  return 'write';
}

const run: Workflow = async (ctx, input) => {
  let request: string;
  try {
    request = await readRequest(input, ctx.startupDirectory);
  } catch (cause) {
    ctx.log({ error: cause instanceof Error ? cause.message : String(cause) });
    return 2;
  }
  await ctx.phase(
    {
      name: 'request',
      kind: 'engineer',
      owner: 'engineer',
      description: '记录工程师发起质量检查的请求',
    },
    (phase) => {
      phase.log({ input: request });
      return Promise.resolve();
    },
  );
  await ctx.phase(
    {
      name: 'quality',
      kind: 'code',
      owner: 'quality',
      description: '执行全部适用的已登记质量检查并记录结果',
    },
    async (phase) => {
      const result = await phase.checks();
      phase.log({
        passed: result.passed,
        checks: `${result.checks.filter((check) => check.passed).length}/${result.checks.length}`,
        artifacts: result.artifacts,
      });
      if (!result.passed)
        throw new Error('质量检查未通过：' + result.failures.join('; '));
      return result;
    },
  );
  return ctx.finish();
};
export default run;
