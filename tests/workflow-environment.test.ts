import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { listResourceOccupancies } from '../src/modules/coordination/index.js';
import { ConfigurationError } from '../src/modules/configuration/index.js';
import { prepareRunEnvironment } from '../src/modules/runs/index.js';
import { listRunEvents } from '../src/modules/runs/index.js';
import { WorkflowError } from '../src/modules/workflows/index.js';
import { git, projectEnvironment } from './project-support.js';

await test('阶段 2 集成：关联树和 --cwd 使用唯一安装、项目源码和配置，访问在准入前固定', async (t) => {
  const env = projectEnvironment(t);
  const project = await env.projects.initialize(env.main);
  const linked = join(env.directory, 'linked');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  mkdirSync(join(linked, 'nested'));
  // 关联树中的同名源码不能替换唯一共享安装。
  mkdirSync(join(linked, '.sofa/workflows'), { recursive: true });
  writeFileSync(
    join(linked, '.sofa/workflows/select.ts'),
    'throw new Error("错误分支源码")',
  );
  const globalDirectory = join(env.directory, 'global-workflows');
  mkdirSync(globalDirectory);
  writeFileSync(join(env.directory, 'package.json'), '{"type":"module"}');
  const code = `export function options(command) { command.option('--role <role>', '', undefined, 'scout'); }
    export function workspaceAccess(input) { return input.options.role === 'scout' ? 'read' : 'write'; }
    export default async function run() { return '共享项目源码'; }`;
  writeFileSync(join(project.workflowsPath, 'select.ts'), code);
  writeFileSync(
    join(globalDirectory, 'select.ts'),
    'export default async function run() { return "全局源码"; }',
  );
  await env.projects.withConfiguration(env.main, (configuration) => {
    configuration.set('global', 'defaults.model', '全局模型');
    configuration.set('project', 'defaults.model', '项目模型');
    configuration.set('project', 'workspace.prepare', [
      [process.execPath, '-e', 'throw new Error("不能执行准备")'],
    ]);
  });
  const dependencies = {
    projects: env.projects,
    workspaces: env.workspaces,
    globalWorkflowsDirectory: globalDirectory,
  };
  const options = {
    startupDirectory: env.directory,
    workflow: 'project:select',
    args: ['请求.md', '--cwd', 'linked/nested', '--role', 'scout'],
    requireQuality: false,
  };
  const prepared = await prepareRunEnvironment(options, dependencies);
  assert.equal(prepared.project.projectId, project.projectId);
  assert.equal(prepared.project.installationPath, project.installationPath);
  assert.equal(
    prepared.workflow.path,
    join(project.workflowsPath, 'select.ts'),
  );
  assert.equal(prepared.configuration.values.defaults.model, '项目模型');
  assert.equal(prepared.configuration.sources['defaults.model'], 'project');
  assert.equal(prepared.configuration.sources['codex.auth'], 'global');
  assert.equal(prepared.workspace.startupDirectory, env.directory);
  assert.equal(prepared.workspace.mainWorkspacePath, env.main);
  assert.equal(prepared.workspace.selected.workspacePath, linked);
  assert.equal(prepared.workspace.workspacePath, linked);
  assert.equal(prepared.parsed.workspaceAccess, 'read');
  assert.deepEqual(prepared.parsed.input.positionals, ['请求.md']);
  assert.equal(
    await prepared.workflow.entry({}, prepared.parsed.input),
    '共享项目源码',
  );
  const overridden = await prepareRunEnvironment(
    {
      ...options,
      configurationParameters: { defaults: { model: '本次模型' } },
    },
    dependencies,
  );
  assert.equal(
    overridden.configuration.sources['defaults.model'],
    'parameters',
  );
  assert.equal(overridden.configuration.values.defaults.model, '本次模型');
  await env.projects.withConfiguration(linked, (configuration) =>
    assert.equal(
      configuration.snapshot({}, { requireQuality: false }).values.defaults
        .model,
      '项目模型',
    ),
  );
  const global = await prepareRunEnvironment(
    { ...options, workflow: 'global:select', args: ['--cwd', linked] },
    dependencies,
  );
  assert.equal(
    await global.workflow.entry({}, global.parsed.input),
    '全局源码',
  );
  assert.equal(global.parsed.workspaceAccess, 'write');
  const fromLinked = await prepareRunEnvironment(
    { ...options, startupDirectory: join(linked, 'nested'), args: [] },
    dependencies,
  );
  assert.equal(fromLinked.project.projectId, project.projectId);
  assert.equal(fromLinked.workspace.workspacePath, linked);
  assert.deepEqual(listResourceOccupancies(env.database), []);
  assert.deepEqual(listRunEvents(env.database, env.scope.host.runId), []);
});

await test('阶段 2 集成：尚未创建的新树计划、无效配置和来源拒绝没有运行或业务副作用', async (t) => {
  const env = projectEnvironment(t);
  const project = await env.projects.initialize(env.main);
  writeFileSync(join(env.directory, 'package.json'), '{"type":"module"}');
  writeFileSync(
    join(project.workflowsPath, 'plan.ts'),
    'export function workspaceAccess() { return "read"; } export default async function run() {}',
  );
  const dependencies = {
    projects: env.projects,
    workspaces: env.workspaces,
    globalWorkflowsDirectory: join(env.directory, 'missing-global'),
  };
  const options = {
    startupDirectory: env.main,
    workflow: 'project:plan',
    args: [
      '--new-worktree',
      '--branch',
      '新分支',
      '--worktree-dir',
      '../future',
    ],
    requireQuality: false,
  };
  const prepared = await prepareRunEnvironment(options, dependencies);
  assert.equal(prepared.workspace.mode, 'new');
  assert.equal(prepared.workspace.workspacePath, join(env.directory, 'future'));
  assert.equal(prepared.parsed.workspaceAccess, 'read');
  assert.equal(existsSync(prepared.workspace.workspacePath), false);
  assert.equal(git(env.main, 'branch', '--list', '新分支'), '');
  await assert.rejects(
    prepareRunEnvironment({ ...options, requireQuality: true }, dependencies),
    ConfigurationError,
  );
  await env.projects.withConfiguration(env.main, (configuration) =>
    configuration.unset('global', 'defaults.model'),
  );
  await assert.rejects(
    prepareRunEnvironment(options, dependencies),
    ConfigurationError,
  );
  await assert.rejects(
    prepareRunEnvironment(
      { ...options, workflow: 'global:plan' },
      dependencies,
    ),
    (error: unknown) =>
      error instanceof WorkflowError && error.reason === 'not-found',
  );
  await assert.rejects(
    prepareRunEnvironment({ ...options, workflow: 'plan' }, dependencies),
    WorkflowError,
  );
  await assert.rejects(
    prepareRunEnvironment({ ...options, args: ['--unknown'] }, dependencies),
    WorkflowError,
  );
  assert.deepEqual(listResourceOccupancies(env.database), []);
  assert.deepEqual(listRunEvents(env.database, env.scope.host.runId), []);
  assert.equal(existsSync(prepared.workspace.workspacePath), false);
});
