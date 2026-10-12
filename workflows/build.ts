import type { RunContext, WorkflowInput, WorkflowOptionRegistrar } from 'sofa';
import { deliverSpecification } from './common/delivery.js';
import { readRequest } from './common/request.js';
export function options(registrar: WorkflowOptionRegistrar): void {
  registrar.option(
    '--spec <路径>',
    '交付执行工作树中的已有 specs/<spec_key>/spec.md',
  );
}
export default async function build(
  ctx: RunContext,
  input: WorkflowInput,
): Promise<0 | 1 | 2> {
  if (ctx.recovery) {
    if (Object.keys(input.options).length || input.positionals.length > 1) {
      ctx.log({ error: '恢复只接受可选附加请求，不接受重新指定交付目标' });
      return 2;
    }
    const instructions = input.positionals.length
      ? await readRequest(input, ctx.startupDirectory, 'build 恢复')
      : undefined;
    return deliverSpecification(ctx, undefined, instructions);
  }
  const spec = input.options.spec;
  if (
    input.positionals.length ||
    Object.keys(input.options).some((name) => name !== 'spec') ||
    typeof spec !== 'string' ||
    !/^specs\/[A-Za-z0-9][A-Za-z0-9._-]*\/spec\.md$/.test(spec)
  ) {
    ctx.log({
      error:
        '本版 build 仅支持 --spec specs/<spec_key>/spec.md；恢复请使用 runs resume/retry；直接请求和任务目标随后续切片提供',
    });
    return 2;
  }
  return deliverSpecification(ctx, spec);
}
