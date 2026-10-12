import assert from 'node:assert/strict';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { repositoryPath, runNode, successfulNode } from './probe-support.js';

const hostPath = join(repositoryPath, 'tests/fixtures/workflow-loader.ts');
const compilerPath = join(repositoryPath, 'node_modules/typescript/bin/tsc');

await test('仓库工作流通过发布类型入口编译、检出错误字段，并经实际加载器运行', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-workflow-probe-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const workflowPath = join(directory, '.sofa/workflow');
  cpSync(join(repositoryPath, 'workflows'), workflowPath, {
    recursive: true,
    filter: (path) =>
      !path.includes('node_modules') && !path.endsWith('pnpm-lock.yaml'),
  });
  const modulesPath = join(workflowPath, 'node_modules');
  mkdirSync(modulesPath);
  // 独立源码现已声明 Node 类型开发依赖，模拟安装该依赖后的类型环境。
  mkdirSync(join(modulesPath, '@types'));
  symlinkSync(
    join(repositoryPath, 'node_modules/@types/node'),
    join(modulesPath, '@types/node'),
    'dir',
  );
  // 仅复制发布目录和包元数据，确保类型解析不借用 src 或 tsconfig paths。
  const packagePath = join(modulesPath, 'sofa');
  mkdirSync(packagePath);
  cpSync(join(repositoryPath, 'dist'), join(packagePath, 'dist'), {
    recursive: true,
  });
  cpSync(
    join(repositoryPath, 'package.json'),
    join(packagePath, 'package.json'),
  );
  const entryPath = join(workflowPath, 'probe.ts');
  successfulNode([compilerPath, '-p', workflowPath], directory);

  const entry = readFileSync(entryPath, 'utf8');
  writeFileSync(
    entryPath,
    entry.replace('{ path: message(input) }', '{ path: 123 }'),
  );
  const invalidType = runNode([compilerPath, '-p', workflowPath], directory);
  assert.notEqual(invalidType.status, 0);
  assert.match(invalidType.stdout, /not assignable to type 'string'/);
  writeFileSync(entryPath, entry);

  // 运行时只有宿主自带的 tsx；工作流不再能找到 SOFA 包。
  rmSync(modulesPath, { recursive: true });
  assert.equal(
    successfulNode(
      [
        hostPath,
        workflowPath,
        join(directory, 'workspace/.sofa/workflows'),
        'global:probe',
        '--probe-context',
        '输入',
      ],
      directory,
    ),
    '共用源码：输入\n',
  );
});
