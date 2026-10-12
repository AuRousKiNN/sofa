import assert from 'node:assert/strict';
import { createWorkflows } from '../../dist/modules/workflows/index.js';

const globalDirectory = process.argv[2];
const projectDirectory = process.argv[3];
const reference = process.argv[4];
assert.ok(globalDirectory && projectDirectory && reference);
const workflow = await createWorkflows({
  globalDirectory,
  projectDirectory,
}).load(reference);
if (process.argv[5] === '--probe-context') {
  const input = process.argv[6];
  assert.ok(input);
  // 仓库 probe.ts 使用早期探针上下文及 string 输入，不属于正式工作流合同。
  // createWorkflows 已检查函数入口；这里只按该已知样例的签名调用。
  const entry: unknown = workflow.entry;
  const run = entry as (
    context: { record(artifact: { readonly path: string }): Promise<void> },
    input: string,
  ) => Promise<void>;
  await run(
    {
      record(artifact) {
        console.log(artifact.path);
        return Promise.resolve();
      },
    },
    input,
  );
} else {
  const parsed = await workflow.parse(process.argv.slice(5));
  console.log(await workflow.entry({}, parsed.input));
}
