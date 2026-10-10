import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { checkArchitecture } from '../scripts/architecture.js';
import { repositoryPath } from './probe-support.js';

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-architecture-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  function write(path: string, content: string) {
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  write('package.json', '{"type":"module"}');
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        types: [],
        paths: { '#storage/*': ['./src/modules/storage/*'] },
      },
      include: ['src/**/*.ts', 'tests/**/*.ts', 'scripts/**/*.ts'],
    }),
  );
  write(
    'workflows/tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        types: [],
      },
      include: ['**/*.ts'],
    }),
  );
  write('src/main.ts', 'export {};');
  write(
    'src/index.ts',
    "export type { ArtifactRef } from './workflow-contract.js';",
  );
  write(
    'src/workflow-contract.ts',
    'export interface ArtifactRef { path: string }',
  );
  write('workflows/probe.ts', 'export {};');
  return { directory, write, check: () => checkArchitecture(directory) };
}

// 合同来自 ADR，验证整张依赖表，避免检查器配置与文档逐渐分叉。
const adr = readFileSync(
  join(repositoryPath, 'docs/adr/0001-foundation-module-architecture.md'),
  'utf8',
);
const dependencyTable = adr
  .split('### 一级依赖表')[1]
  ?.split('### Interface')[0];
assert.ok(dependencyTable);
const policy = [...dependencyTable.matchAll(/^\| `([^`]+)` \| (.+) \|$/gm)].map(
  (row) => {
    const owner = row[1];
    const targets = row[2];
    assert.ok(owner && targets);
    return {
      owner,
      targets: [...targets.matchAll(/`([^`]+)`/g)].map((match) => {
        const target = match[1];
        assert.ok(target);
        return target;
      }),
    };
  },
);
assert.equal(policy.length, 12);

for (const typeOnly of [false, true]) {
  await test(`ADR 允许的全部 Module 依赖通过检查（${typeOnly ? '类型' : '运行时'}导入）`, (t) => {
    const project = fixture(t);
    for (const { owner, targets } of policy) {
      project.write(
        `src/modules/${owner}/index.ts`,
        [
          'export interface Contract {}',
          ...targets.map((target, index) =>
            typeOnly
              ? `import type { Contract as C${index} } from '../${target}/index.js';`
              : `import * as c${index} from '../${target}/index.js';`,
          ),
        ].join('\n'),
      );
    }
    assert.deepEqual(project.check(), []);
  });
}

await test('ADR 禁止的全部 Module 方向被识别，包括仅用于类型的依赖', (t) => {
  const project = fixture(t);
  const forbidden: string[] = [];
  for (const { owner, targets } of policy) {
    const rejected = policy
      .map((entry) => entry.owner)
      .filter((target) => target !== owner && !targets.includes(target));
    for (const target of rejected)
      forbidden.push(`Module ${owner} 不允许依赖 ${target}`);
    project.write(
      `src/modules/${owner}/index.ts`,
      [
        'export interface Contract {}',
        ...rejected.map(
          (target, index) =>
            `import type { Contract as C${index} } from '../${target}/index.js';`,
        ),
      ].join('\n'),
    );
  }
  assert.deepEqual(
    project
      .check()
      .filter((item) => item.code === 'forbidden-dependency')
      .map((item) => item.message)
      .sort(),
    forbidden.sort(),
  );
});

for (const statement of [
  "import type { Contract } from '../storage/private.js';",
  "import { type Contract } from '../storage/private.js';",
  "export * from '../storage/private.js';",
  "export type { Contract } from '../storage/private.js';",
  "type Contract = import('../storage/private.js').Contract;",
  "const storage = import('../storage/private.js');",
  "import storage = require('../storage/private.js');",
  "const storage = require('../storage/private.js');",
]) {
  await test(`跨 Module 内部路径导入被拒绝：${statement}`, (t) => {
    const project = fixture(t);
    project.write(
      'src/modules/storage/private.ts',
      'export interface Contract {}',
    );
    project.write('src/modules/projects/index.ts', statement);
    const violations = project.check();
    assert.equal(violations.length, 1);
    assert.equal(violations[0]?.code, 'private-module-import');
    assert.equal(violations[0]?.file, 'src/modules/projects/index.ts');
    assert.equal(violations[0]?.line, 1);
  });
}

await test('Module 自身可使用内部实现，外部调用者经 index.ts 使用 Interface', (t) => {
  const project = fixture(t);
  project.write('src/modules/storage/private.ts', 'export const value = 1;');
  project.write(
    'src/modules/storage/index.ts',
    "export { value } from './private.js';",
  );
  project.write(
    'src/modules/projects/index.ts',
    "import { value } from '../storage/index.js';",
  );
  project.write(
    'src/main.ts',
    "import * as projects from './modules/projects/index.js';",
  );
  assert.deepEqual(project.check(), []);
});

await test('路径别名按实际目标检查，不能绕过公开入口', (t) => {
  const project = fixture(t);
  project.write(
    'src/modules/storage/private.ts',
    'export interface Contract {}',
  );
  project.write(
    'src/modules/projects/index.ts',
    "import type { Contract } from '#storage/private.js';",
  );
  assert.equal(project.check()[0]?.code, 'private-module-import');
});

for (const declaration of [false, true]) {
  await test(`同 Module 循环依赖被拒绝（${declaration ? '声明' : '源码'}类型依赖）`, (t) => {
    const project = fixture(t);
    project.write(
      'src/modules/storage/index.ts',
      "export type { Contract } from './private.js';",
    );
    project.write(
      `src/modules/storage/private.${declaration ? 'd.ts' : 'ts'}`,
      "import type { Contract as Public } from './index.js'; export interface Contract { parent: Public }",
    );
    const cycle = project
      .check()
      .find((item) => item.code === 'dependency-cycle');
    assert.ok(cycle);
    assert.match(cycle.message, /storage\/index.ts/);
    assert.match(cycle.message, /storage\/private/);
  });
}

await test('独立工作流与共用源码的循环也被拒绝', (t) => {
  const project = fixture(t);
  project.write(
    'workflows/probe.ts',
    "export { value } from './common/value.js';",
  );
  project.write(
    'workflows/common/value.ts',
    "import '../probe.js'; export const value = 1;",
  );
  const cycle = project
    .check()
    .find((item) => item.code === 'dependency-cycle');
  assert.ok(cycle);
  assert.match(cycle.message, /workflows\/probe.ts/);
});

await test('独立工作流可使用包公开类型和本地依赖，不能使用宿主源码或运行时入口', (t) => {
  const project = fixture(t);
  project.write('workflows/common/value.ts', 'export const value = 1;');
  for (const statement of [
    "import type { ArtifactRef } from 'sofa';",
    "import { type ArtifactRef } from 'sofa';",
    "export type { ArtifactRef } from 'sofa';",
    "type Artifact = import('sofa').ArtifactRef;",
  ]) {
    project.write(
      'workflows/probe.ts',
      `${statement} import { value } from './common/value.js';`,
    );
    assert.deepEqual(project.check(), [], statement);
  }
  for (const statement of [
    "import * as sofa from 'sofa';",
    "import 'sofa';",
    "const sofa = import('sofa');",
    "import type { ArtifactRef } from '../src/index.js';",
    "import '../src/main.js';",
  ]) {
    project.write('workflows/probe.ts', statement);
    assert.ok(
      project.check().some((item) => item.code === 'workflow-host-import'),
      statement,
    );
  }
  project.write(
    'workflows/probe.ts',
    "import type { ArtifactRef } from 'sofa/dist/workflow-contract.js';",
  );
  assert.equal(project.check()[0]?.code, 'private-package-import');
});

await test('主程序不能借工作流、测试、工程脚本或顶层组装绕过 Module 边界', (t) => {
  const project = fixture(t);
  project.write('src/modules/storage/index.ts', "import '../../bootstrap.js';");
  project.write('src/bootstrap.ts', 'export {};');
  assert.equal(project.check()[0]?.code, 'module-root-import');
  for (const target of [
    'workflows/probe.ts',
    'tests/helper.ts',
    'scripts/helper.ts',
  ]) {
    project.write(target, 'export {};');
    project.write(
      'src/main.ts',
      `import '../${target.replace('.ts', '.js')}';`,
    );
    assert.ok(
      project.check().some((item) => item.code === 'host-scope-import'),
      target,
    );
  }
});

await test('未知 Module、本地依赖缺失与无法静态解析的加载明确失败', (t) => {
  const project = fixture(t);
  project.write('src/modules/unknown/index.ts', 'export {};');
  project.write(
    'workflows/probe.ts',
    "import './missing.js'; const path = './value.js'; import(path);",
  );
  assert.deepEqual(
    project
      .check()
      .map((item) => item.code)
      .sort(),
    ['unknown-module', 'unresolved-import', 'unverifiable-import'].sort(),
  );
});

await test('读取不到检查配置时失败，不把空检查当成通过', (t) => {
  const project = fixture(t);
  rmSync(join(project.directory, 'workflows/tsconfig.json'));
  assert.throws(() => project.check(), /Cannot read file/);
});

await test('跨 Module 循环同时报告违规方向和循环路径', (t) => {
  const project = fixture(t);
  project.write('src/modules/cli/index.ts', "import '../runs/index.js';");
  project.write('src/modules/runs/index.ts', "import '../cli/index.js';");
  assert.deepEqual(
    project
      .check()
      .map((item) => item.code)
      .sort(),
    ['forbidden-dependency', 'dependency-cycle'].sort(),
  );
});

await test('跨 Module 集成测试也只能从公开入口导入，内部测试可在所属 Module 内使用实现', (t) => {
  const project = fixture(t);
  project.write('src/modules/storage/private.ts', 'export const value = 1;');
  project.write(
    'src/modules/storage/internal.test.ts',
    "import { value } from './private.js';",
  );
  project.write(
    'tests/integration.ts',
    "import { value } from '../src/modules/storage/private.js';",
  );
  const diagnostics = project.check();
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0]?.code, 'private-module-import');
  assert.equal(diagnostics[0]?.file, 'tests/integration.ts');
});

await test('独立工作流的普通本地依赖不被误当成宿主导入', (t) => {
  const project = fixture(t);
  project.write(
    'workflows/node_modules/example/package.json',
    '{"name":"example","type":"module","exports":"./index.d.ts"}',
  );
  project.write(
    'workflows/node_modules/example/index.d.ts',
    'export interface Value {}',
  );
  project.write('workflows/probe.ts', "import type { Value } from 'example';");
  assert.deepEqual(project.check(), []);
});

await test('NodeNext 条件导入使用实际 import/require 分支，不能隐藏内部路径', (t) => {
  const project = fixture(t);
  project.write(
    'package.json',
    JSON.stringify({
      type: 'module',
      imports: {
        '#conditional': {
          import: './src/modules/storage/private.ts',
          require: './src/modules/storage/index.ts',
        },
      },
    }),
  );
  project.write(
    'src/modules/storage/private.ts',
    'export interface Contract {}',
  );
  project.write(
    'src/modules/storage/index.ts',
    "export type { Contract } from './private.js';",
  );
  project.write(
    'src/modules/projects/index.ts',
    "import type { Contract } from '#conditional';",
  );
  assert.equal(project.check()[0]?.code, 'private-module-import');
  for (const statement of [
    "import storage = require('#conditional');",
    "const storage = require('#conditional');",
  ]) {
    project.write('src/modules/projects/index.ts', statement);
    assert.deepEqual(project.check(), []);
  }
});

await test('跨范围违规导入不改变被导入文件所属 tsconfig 的路径解析', (t) => {
  const project = fixture(t);
  project.write(
    'src/modules/storage/private.ts',
    'export interface Contract {}',
  );
  project.write(
    'src/modules/projects/index.ts',
    "import type { Contract } from '#storage/private.js';",
  );
  project.write(
    'workflows/probe.ts',
    "import '../src/modules/projects/index.js';",
  );
  const codes = project.check().map((item) => item.code);
  assert.ok(codes.includes('private-module-import'));
  assert.ok(codes.includes('workflow-host-import'));
  assert.ok(!codes.includes('unresolved-import'));
});
