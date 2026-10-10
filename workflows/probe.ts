import type { ArtifactRef } from 'sofa';
import { message } from './common/message.js';

// 仅用于源码加载和类型解析探针，不作为正式工作流的执行上下文。
interface ProbeContext {
  record(artifact: ArtifactRef): Promise<void>;
}

export default async function run(
  ctx: ProbeContext,
  input: string,
): Promise<void> {
  await ctx.record({ path: message(input) });
}
