import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import {
  createWorkflows,
  parseWorkflowPublicOptions,
  WorkflowError,
} from './index.js';

function environment(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-workflows-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
  const globalDirectory = join(directory, '全局 with spaces');
  const projectDirectory = join(directory, '项目');
  mkdirSync(globalDirectory);
  mkdirSync(projectDirectory);
  return {
    directory,
    globalDirectory,
    projectDirectory,
    workflows: createWorkflows({ globalDirectory, projectDirectory }),
    source(
      name: string,
      code: string,
      source: 'global' | 'project' = 'global',
    ) {
      writeFileSync(
        join(
          source === 'global' ? globalDirectory : projectDirectory,
          `${name}.ts`,
        ),
        code,
      );
      return `${source}:${name}`;
    },
  };
}
function reason(expected: WorkflowError['reason']) {
  return (error: unknown) =>
    error instanceof WorkflowError && error.reason === expected;
}

await test('发现顶层 TypeScript 入口，保留同名的两种来源，列表不执行源码', async (t) => {
  const env = environment(t);
  env.source('build', 'throw new Error("列表不能加载源码")');
  env.source(
    'build',
    'export default async function run() { return 0; }',
    'project',
  );
  env.source('types.d', 'export interface Example {}');
  writeFileSync(join(env.globalDirectory, 'ignored.js'), '');
  mkdirSync(join(env.globalDirectory, 'common'));
  writeFileSync(join(env.globalDirectory, 'common/helper.ts'), '');
  const entries = await env.workflows.list();
  assert.deepEqual(
    entries.map((entry) => entry.reference),
    ['global:build', 'project:build'],
  );
  assert.equal(Object.isFrozen(entries), true);
  assert.equal(
    (await env.workflows.resolve('project:build')).path,
    join(env.projectDirectory, 'build.ts'),
  );
});
await test('缺失全局目录列表为空，项目来源缺失及损坏目录明确拒绝', async (t) => {
  const env = environment(t);
  const workflows = createWorkflows({
    globalDirectory: join(env.directory, 'missing'),
  });
  assert.deepEqual(await workflows.list(), []);
  await assert.rejects(workflows.resolve('global:build'), reason('not-found'));
  await assert.rejects(
    workflows.resolve('project:build'),
    reason('source-unavailable'),
  );
  rmSync(env.projectDirectory, { recursive: true });
  await assert.rejects(env.workflows.list(), reason('discovery'));
  writeFileSync(env.projectDirectory, '不是目录');
  await assert.rejects(env.workflows.list(), reason('discovery'));
  assert.throws(
    () => createWorkflows({ globalDirectory: 'relative' }),
    reason('discovery'),
  );
});
await test('显式来源禁止隐式覆盖、回退和路径穿越', async (t) => {
  const env = environment(t);
  env.source('only', 'export default async function run() {}', 'project');
  await assert.rejects(
    env.workflows.resolve('global:only'),
    reason('not-found'),
  );
  for (const reference of [
    'only',
    'other:only',
    'global:../only',
    'global:/only',
    'project:only.ts',
    'global:only:extra',
    'global:',
  ])
    await assert.rejects(env.workflows.resolve(reference), reason('reference'));
  mkdirSync(join(env.globalDirectory, 'directory.ts'));
  await assert.rejects(
    env.workflows.resolve('global:directory'),
    reason('discovery'),
  );
});
for (const [name, code, expected] of [
  ['missing-default', 'export const example = 1;', 'entry'],
  ['non-function', 'export default 1;', 'entry'],
  ['syntax', 'export default async function {', 'load'],
  [
    'dependency',
    'import "sofa-missing-dependency"; export default async function run() {}',
    'load',
  ],
  [
    'throws',
    'throw new Error("原始源码失败"); export default async function run() {}',
    'load',
  ],
  [
    'bad-options',
    'export const options = {}; export default async function run() {}',
    'declaration',
  ],
  [
    'bad-access',
    'export const workspaceAccess = "read"; export default async function run() {}',
    'declaration',
  ],
] as const) {
  await test(`加载失败保留来源、路径及原始原因：${name}`, async (t) => {
    const env = environment(t);
    const reference = env.source(name, code);
    await assert.rejects(env.workflows.load(reference), (error: unknown) => {
      assert.ok(error instanceof WorkflowError);
      assert.equal(error.reason, expected);
      assert.equal(error.reference, reference);
      assert.equal(error.path, join(env.globalDirectory, `${name}.ts`));
      if (expected !== 'entry') assert.ok(error.cause instanceof Error);
      if (name === 'dependency')
        assert.match(error.message, /sofa-missing-dependency/);
      if (name === 'throws') assert.match(error.message, /原始源码失败/);
      return true;
    });
  });
}
await test('普通函数注册选项，解析后区分公共参数并固定只读访问与默认独占', async (t) => {
  const env = environment(t);
  const reference = env.source(
    'roles',
    `
    export async function options(command) {
      command.option('-r, --role <role>', '角色', undefined, 'scout')
        .option('--count <number>', '次数', Number, 2)
        .option('--no-color', '关闭颜色');
    }
    export function workspaceAccess(input) { return input.options.role === 'scout' ? 'read' : 'write'; }
    export default async function run(ctx, input) { return input.options.role; }
  `,
  );
  const workflow = await env.workflows.load(reference);
  const parsed = await workflow.parse([
    '请求',
    '--cwd',
    '/tmp',
    '--count',
    '3',
    '--no-color',
    '-r',
    'scout',
    '另一个请求',
  ]);
  assert.deepEqual(parsed.publicOptions, { cwd: '/tmp' });
  assert.deepEqual(parsed.input, {
    positionals: ['请求', '另一个请求'],
    options: { role: 'scout', count: 3, color: false },
  });
  assert.equal(parsed.workspaceAccess, 'read');
  assert.equal(await workflow.entry({}, parsed.input), 'scout');
  assert.equal(
    (await workflow.parse(['--role=builder'])).workspaceAccess,
    'write',
  );
  const again = await workflow.parse([]);
  assert.equal(again.workspaceAccess, 'read');
  assert.deepEqual(again.input.options, {
    role: 'scout',
    count: 2,
    color: true,
  });
  assert.equal(Reflect.set(parsed.input.options, 'role', 'builder'), false);
  for (const object of [
    parsed,
    parsed.publicOptions,
    parsed.input,
    parsed.input.positionals,
    parsed.input.options,
  ])
    assert.equal(Object.isFrozen(object), true);
  const plain = await env.workflows.load(
    env.source('plain', 'export default async function run() { return 0; }'),
  );
  assert.equal((await plain.parse([])).workspaceAccess, 'write');
});
for (const flags of [
  '--cwd <path>',
  '--no-cwd',
  '-h, --host',
  '--help',
  '--new-worktree',
  '--base <ref>',
  '--branch <name>',
  '--worktree-dir <path>',
  '--run-id <id>',
  '--newWorktree',
  '--constructor',
  '--__proto__',
  '-r',
]) {
  await test(`拒绝保留名称或无效选项声明：${flags}`, async (t) => {
    const env = environment(t);
    const reference = env.source(
      'conflict',
      `export function options(command) { command.option(${JSON.stringify(flags)}, '冲突'); } export default async function run() {}`,
    );
    await assert.rejects(env.workflows.load(reference), reason('declaration'));
  });
}
await test('重复长名、短名和否定选项属性碰撞拒绝；声明失败不会吞掉原因', async (t) => {
  const env = environment(t);
  for (const [name, declarations] of [
    ['long', "command.option('--role <role>', '').option('--role', '')"],
    ['short', "command.option('-r, --role', '').option('-r, --other', '')"],
    ['negative', "command.option('--color', '').option('--no-color', '')"],
    ['throws', "throw new Error('原始声明失败')"],
  ]) {
    const reference = env.source(
      String(name),
      `export function options(command) { ${declarations}; } export default async function run() {}`,
    );
    await assert.rejects(env.workflows.load(reference), reason('declaration'));
  }
});
await test('未知选项、缺值、解析失败和错误工作树参数均拒绝；位置参数分隔符有效', async (t) => {
  const env = environment(t);
  const workflow = await env.workflows.load(
    env.source(
      'parse',
      `export function options(command) {
    command.option('--value <json>', 'JSON', JSON.parse);
  } export default async function run() {}`,
    ),
  );
  for (const args of [
    ['--unknown'],
    ['--value'],
    ['--value', 'invalid-json'],
    ['--base', 'main'],
    ['--cwd', ''],
    ['--branch', 'x'],
    ['--worktree-dir', '/tmp'],
  ])
    await assert.rejects(workflow.parse(args), reason('options'));
  const parsed = await workflow.parse([
    '--value',
    '{"items":[1]}',
    '--new-worktree',
    '--branch',
    'test',
    '--',
    '--literal',
  ]);
  assert.deepEqual(parsed.input.positionals, ['--literal']);
  assert.deepEqual(parsed.input.options, { value: { items: [1] } });
  const value = parsed.input.options.value;
  assert.ok(typeof value === 'object' && value !== null && 'items' in value);
  assert.equal(Object.isFrozen(value), true);
  assert.equal(Object.isFrozen(value.items), true);
  assert.deepEqual(
    parseWorkflowPublicOptions(['--role', 'scout', '--cwd', '../B']),
    { cwd: '../B' },
  );
  assert.deepEqual(parseWorkflowPublicOptions(['--', '--cwd', '../B']), {});
  assert.throws(() => parseWorkflowPublicOptions(['--cwd']), reason('options'));
});
await test('无效访问返回或声明修改已解析输入明确拒绝，不调用默认入口', async (t) => {
  const env = environment(t);
  for (const [name, body] of [
    ['invalid', "return 'readonly'"],
    ['throws', "throw new Error('原始访问失败')"],
    ['mutates', "input.options.role = 'builder'; return 'read'"],
  ]) {
    const workflow = await env.workflows.load(
      env.source(
        String(name),
        `
      export function workspaceAccess(input) { ${body}; }
      export default async function run() { throw new Error('不能执行入口'); }
    `,
      ),
    );
    await assert.rejects(workflow.parse([]), reason('access'));
  }
});
