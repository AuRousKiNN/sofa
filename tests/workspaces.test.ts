import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createProcessScope } from '../src/modules/processes/index.js';
import { openDatabase } from '../src/modules/storage/index.js';
import { createWorkspaces } from '../src/modules/workspaces/index.js';

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 10_000,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.replace(/\n$/, '');
}

function environment(t: TestContext) {
  const directory = realpathSync(
    mkdtempSync(join(tmpdir(), 'sofa-workspaces-')),
  );
  const main = join(directory, '主项目 with spaces');
  mkdirSync(join(main, 'nested'), { recursive: true });
  mkdirSync(join(main, 'specs'));
  git(main, 'init', '-b', 'main');
  git(main, 'config', 'user.name', 'SOFA 测试');
  git(main, 'config', 'user.email', 'test@sofa.invalid');
  git(main, 'config', 'commit.gpgsign', 'false');
  git(main, 'config', 'core.hooksPath', '/dev/null');
  writeFileSync(join(main, '.gitignore'), 'dependencies/\n.env\n');
  writeFileSync(join(main, 'source.txt'), '初始代码\n');
  writeFileSync(join(main, 'specs', 'committed.md'), '已提交规格\n');
  git(main, 'add', '.');
  git(main, 'commit', '-m', '建立测试仓库');
  const database = openDatabase({
    scope: 'global',
    path: join(directory, 'global.db'),
  });
  const scope = createProcessScope({
    database,
    runId: '工作区测试',
    graceMs: 30,
  });
  const workspaces = createWorkspaces({ processes: scope });
  t.after(async () => {
    const closure = await scope.close({ force: true });
    database.close();
    rmSync(directory, { recursive: true, force: true });
    assert.equal(closure.childrenExited, true);
  });
  return {
    directory,
    main,
    database,
    scope,
    workspaces,
    linked() {
      const path = join(directory, '已有工作树');
      git(main, 'worktree', 'add', '-b', 'linked', path);
      mkdirSync(join(path, 'nested'), { recursive: true });
      return path;
    },
    plan(branch = 'feature/test', extra = {}) {
      return workspaces.plan({
        mode: 'new',
        startupDirectory: main,
        mainWorkspacePath: main,
        branch,
        ...extra,
      });
    },
  };
}

await test('规划后所选分支 HEAD 改变，新工作树仍从规划时的提交创建', async (t) => {
  const env = environment(t);
  const linked = env.linked();
  writeFileSync(join(linked, 'source.txt'), '关联分支代码\n');
  git(linked, 'commit', '-am', '关联分支提交');
  const selectedHead = git(linked, 'rev-parse', 'HEAD');
  writeFileSync(join(linked, 'source.txt'), '未提交代码\n');
  writeFileSync(join(linked, 'specs', 'committed.md'), '未提交规格修订');
  const plan = await env.workspaces.plan({
    mode: 'new',
    startupDirectory: join(linked, 'nested'),
    mainWorkspacePath: env.main,
  });
  assert.equal(plan.mode, 'new');
  if (plan.mode !== 'new') assert.fail('预期新工作树');
  assert.equal(plan.baseCommit, selectedHead);
  assert.equal(
    dirname(plan.workspacePath),
    join(env.directory, '主项目 with spaces.worktrees'),
  );
  assert.equal(existsSync(plan.workspacePath), false);
  assert.equal(git(env.main, 'branch', '--list', plan.branch), '');
  // 起点已固定，规划后 HEAD 的变化不能改变目标提交。
  writeFileSync(join(linked, 'source.txt'), '后续提交\n');
  git(linked, 'add', 'source.txt');
  git(linked, 'commit', '-m', '规划后改变 HEAD');
  const result = await env.workspaces.materialize(plan);
  assert.equal(result.status, 'ready');
  assert.equal(git(plan.workspacePath, 'rev-parse', 'HEAD'), selectedHead);
  assert.equal(
    git(plan.workspacePath, 'branch', '--show-current'),
    plan.branch,
  );
  assert.equal(
    readFileSync(join(plan.workspacePath, 'source.txt'), 'utf8'),
    '关联分支代码\n',
  );
  assert.equal(
    readFileSync(join(plan.workspacePath, 'specs', 'committed.md'), 'utf8'),
    '已提交规格\n',
  );
  assert.equal(git(plan.workspacePath, 'status', '--porcelain'), '');
});

await test('规划后目标路径被用户创建，实际创建拒绝覆盖用户文件', async (t) => {
  const env = environment(t);
  const plan = await env.plan('raced-path');
  mkdirSync(plan.workspacePath, { recursive: true });
  writeFileSync(join(plan.workspacePath, 'owned.txt'), '用户内容');
  const result = await env.workspaces.materialize(plan);
  assert.equal(result.status, 'failed');
  assert.equal(
    readFileSync(join(plan.workspacePath, 'owned.txt'), 'utf8'),
    '用户内容',
  );
  assert.equal(git(env.main, 'branch', '--list', 'raced-path'), '');
});

await test('规划后祖先改为符号链接，拒绝向另一位置创建工作树', async (t) => {
  const env = environment(t);
  const parent = join(env.directory, 'parent');
  mkdirSync(parent);
  const plan = await env.plan('path-changed', {
    directory: join(parent, 'tree'),
  });
  rmSync(parent, { recursive: true });
  symlinkSync(env.main, parent);
  const result = await env.workspaces.materialize(plan);
  assert.equal(result.status, 'failed');
  assert.equal(existsSync(join(env.main, 'tree')), false);
  assert.equal(git(env.main, 'branch', '--list', 'path-changed'), '');
});
