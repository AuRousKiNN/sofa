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

const hostPath = join(repositoryPath, 'tests/fixtures/workflow-host.ts');
const compilerPath = join(repositoryPath, 'node_modules/typescript/bin/tsc');

for (const source of ['global', 'project']) {
  await test(`${source} 独立工作流通过主包解析类型，新进程读取入口与共用源码更新`, (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'sofa-workflow-probe-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const workflowPath =
      source === 'global'
        ? join(directory, '.sofa/workflow')
        : join(directory, 'workspace/.sofa/workflows');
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
      successfulNode([hostPath, entryPath], directory),
      '共用源码：输入\n',
    );
    writeFileSync(
      entryPath,
      entry.replace('message(input)', 'message(input) + "：入口已更新"'),
    );
    assert.equal(
      successfulNode([hostPath, entryPath], directory),
      '共用源码：输入：入口已更新\n',
    );
    writeFileSync(
      join(workflowPath, 'common/message.ts'),
      `export function message(input: string): string {
  return '共用源码已更新：' + input;
}`,
    );
    assert.equal(
      successfulNode([hostPath, entryPath], directory),
      '共用源码已更新：输入：入口已更新\n',
    );

    // 普通依赖从工作流位置解析；宿主的依赖不作为全局解析路径。
    mkdirSync(modulesPath);
    symlinkSync(
      join(repositoryPath, 'node_modules/commander'),
      join(modulesPath, 'commander'),
      'dir',
    );
    writeFileSync(
      join(workflowPath, 'common/message.ts'),
      `import { Command } from 'commander';
export function message(input: string): string {
  return new Command().name(input).name();
}`,
    );
    assert.equal(
      successfulNode([hostPath, entryPath], directory),
      '输入：入口已更新\n',
    );
    rmSync(modulesPath, { recursive: true });
    const missingDependency = runNode([hostPath, entryPath], directory);
    assert.notEqual(missingDependency.status, 0);
    assert.match(
      missingDependency.stderr,
      /Cannot find (package|module).*commander/,
    );
  });
}

await test('tsx 不代替入口校验，缺少默认函数时明确失败', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-workflow-invalid-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
  const path = join(directory, 'invalid.ts');
  writeFileSync(path, 'export const value: string = "没有入口";');
  const result = runNode([hostPath, path], directory);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /AssertionError/);
});
