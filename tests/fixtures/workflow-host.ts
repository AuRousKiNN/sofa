import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const sourcePath = process.argv[2];
assert.ok(sourcePath);
// tsImport 返回未校验的模块，入口形状在调用前检查。
const loaded: unknown = await tsImport(pathToFileURL(sourcePath).href, {
  parentURL: import.meta.url,
  tsconfig: false,
});
assert.ok(typeof loaded === 'object' && loaded !== null);
assert.ok('default' in loaded && typeof loaded.default === 'function');

interface ProbeContext {
  record(artifact: { readonly path: string }): Promise<void>;
}
// 这里只验证探针约定的调用能力；业务入口校验由后续 workflows Module 实现。
const run = loaded.default as (
  ctx: ProbeContext,
  input: string,
) => Promise<void>;
await run(
  {
    record(artifact) {
      console.log(artifact.path);
      return Promise.resolve();
    },
  },
  '输入',
);
