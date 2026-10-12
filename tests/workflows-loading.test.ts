import assert from 'node:assert/strict';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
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
for (const source of ['global', 'project'] as const) {
  await test(`${source} 实际加载器：公开声明类型、入口与共用源码在后续独立进程更新`, (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'sofa-workflow-loading-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const globalDirectory = join(directory, '.sofa/workflow');
    const projectDirectory = join(directory, 'workspace/.sofa/workflows');
    const workflowPath =
      source === 'global' ? globalDirectory : projectDirectory;
    mkdirSync(join(workflowPath, 'common'), { recursive: true });
    writeFileSync(join(workflowPath, 'package.json'), '{"type":"module"}');
    cpSync(
      join(repositoryPath, 'workflows/tsconfig.json'),
      join(workflowPath, 'tsconfig.json'),
    );
    const modulesPath = join(workflowPath, 'node_modules');
    const packagePath = join(modulesPath, 'sofa');
    mkdirSync(packagePath, { recursive: true });
    mkdirSync(join(modulesPath, '@types'));
    symlinkSync(
      join(repositoryPath, 'node_modules/@types/node'),
      join(modulesPath, '@types/node'),
      'dir',
    );
    cpSync(join(repositoryPath, 'dist'), join(packagePath, 'dist'), {
      recursive: true,
    });
    cpSync(
      join(repositoryPath, 'package.json'),
      join(packagePath, 'package.json'),
    );
    const entryPath = join(workflowPath, 'select.ts');
    const entry = `import type { WorkflowInput, WorkflowOptionsDeclaration, WorkspaceAccessDeclaration } from 'sofa';
      import { message } from './common/message.js';
      export const options: WorkflowOptionsDeclaration = command => { command.option('--role <role>', '', undefined, 'scout'); };
      export const workspaceAccess: WorkspaceAccessDeclaration = input => input.options.role === 'scout' ? 'read' : 'write';
      export default async function run(_ctx: unknown, input: WorkflowInput) { return message(input.positionals[0] ?? ''); }`;
    writeFileSync(entryPath, entry);
    const sharedPath = join(workflowPath, 'common/message.ts');
    writeFileSync(
      sharedPath,
      `export function message(input: string): string { return '共用源码：' + input; }`,
    );
    successfulNode([compilerPath, '-p', workflowPath], directory);
    writeFileSync(
      entryPath,
      entry.replace("? 'read' : 'write'", "? 'readonly' : 'write'"),
    );
    const invalid = runNode([compilerPath, '-p', workflowPath], directory);
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stdout, /not assignable/);
    writeFileSync(entryPath, entry);
    rmSync(modulesPath, { recursive: true });
    const args = [
      hostPath,
      globalDirectory,
      projectDirectory,
      `${source}:select`,
      '输入',
    ];
    assert.equal(successfulNode(args, directory), '共用源码：输入\n');
    writeFileSync(
      entryPath,
      entry.replace(
        "return message(input.positionals[0] ?? '')",
        "return message(input.positionals[0] ?? '') + '：入口已更新'",
      ),
    );
    assert.equal(
      successfulNode(args, directory),
      '共用源码：输入：入口已更新\n',
    );
    writeFileSync(
      sharedPath,
      `export function message(input: string): string { return '共用源码已更新：' + input; }`,
    );
    assert.equal(
      successfulNode(args, directory),
      '共用源码已更新：输入：入口已更新\n',
    );
    mkdirSync(modulesPath);
    symlinkSync(
      join(repositoryPath, 'node_modules/commander'),
      join(modulesPath, 'commander'),
      'dir',
    );
    writeFileSync(
      sharedPath,
      `import { Command } from 'commander'; export function message(input: string): string { return new Command().name(input).name(); }`,
    );
    assert.equal(successfulNode(args, directory), '输入：入口已更新\n');
    rmSync(modulesPath, { recursive: true });
    const missing = runNode(args, directory);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /load/);
    assert.match(missing.stderr, /Cannot find (package|module).*commander/);
  });
}

await test('安装的工作流入口或访问声明无效时明确拒绝运行', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-workflow-invalid-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const globalDirectory = join(directory, '.sofa/workflow');
  const projectDirectory = join(directory, 'workspace/.sofa/workflows');
  mkdirSync(globalDirectory, { recursive: true });
  writeFileSync(join(globalDirectory, 'package.json'), '{"type":"module"}');
  const entryPath = join(globalDirectory, 'select.ts');
  const args = [hostPath, globalDirectory, projectDirectory, 'global:select'];
  writeFileSync(entryPath, 'export const value = 1;');
  const invalidEntry = runNode(args, directory);
  assert.notEqual(invalidEntry.status, 0);
  assert.match(invalidEntry.stderr, /entry/);
  writeFileSync(
    entryPath,
    'export function workspaceAccess() { return "readonly"; } export default async function run() {}',
  );
  const invalidAccess = runNode(args, directory);
  assert.notEqual(invalidAccess.status, 0);
  assert.match(invalidAccess.stderr, /access/);
});
