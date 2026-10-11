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
import {
  createProcessScope,
  listProcessRecords,
} from '../src/modules/processes/index.js';
import { openDatabase } from '../src/modules/storage/index.js';
import {
  createWorkspaces,
  WorkspaceError,
} from '../src/modules/workspaces/index.js';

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
  const initial = git(main, 'rev-parse', 'HEAD');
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
    initial,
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

await test('子目录及符号链接识别同一工作树，关联工作树共享 Git 公共目录', async (t) => {
  const env = environment(t);
  const linked = env.linked();
  writeFileSync(join(linked, 'source.txt'), '未提交内容');
  const alias = join(env.directory, 'alias');
  symlinkSync(linked, alias);
  const main = await env.workspaces.inspect(join(env.main, 'nested'));
  const selected = await env.workspaces.inspect(join(alias, 'nested'));
  assert.equal(main.workspacePath, env.main);
  assert.equal(selected.workspacePath, linked);
  assert.equal(selected.commonDirectory, main.commonDirectory);
  assert.equal(main.commonDirectory, realpathSync(join(env.main, '.git')));
  assert.match(git(linked, 'status', '--porcelain'), /source.txt/);
});

await test('路径识别拒绝非仓库、bare、文件、缺失及相对路径', async (t) => {
  const env = environment(t);
  const bare = join(env.directory, 'bare');
  git(env.directory, 'init', '--bare', bare);
  for (const path of [
    env.directory,
    bare,
    join(env.main, 'source.txt'),
    join(env.directory, 'missing'),
    '.',
  ]) {
    await assert.rejects(env.workspaces.inspect(path), WorkspaceError);
  }
});

await test('cwd 相对启动目录选择脏工作树；已有工作树不执行准备', async (t) => {
  const env = environment(t);
  const linked = env.linked();
  writeFileSync(join(linked, 'source.txt'), '保留已有改动');
  const plan = await env.workspaces.plan({
    mode: 'existing',
    startupDirectory: env.directory,
    mainWorkspacePath: env.main,
    cwd: '已有工作树/nested',
  });
  assert.equal(plan.startupDirectory, env.directory);
  assert.equal(plan.mainWorkspacePath, env.main);
  assert.equal(plan.workspacePath, linked);
  const result = await env.workspaces.materialize(plan, {
    prepare: [['不存在的准备命令']],
  });
  assert.equal(result.status, 'ready');
  assert.equal(
    result.commands.some((command) => command.file === '不存在的准备命令'),
    false,
  );
  assert.equal(
    readFileSync(join(linked, 'source.txt'), 'utf8'),
    '保留已有改动',
  );
});

await test('默认新树从所选关联工作树 HEAD 固定起点，不复制未提交内容或忽略目录', async (t) => {
  const env = environment(t);
  const linked = env.linked();
  writeFileSync(join(linked, 'source.txt'), '关联分支代码\n');
  git(linked, 'commit', '-am', '关联分支提交');
  const selectedHead = git(linked, 'rev-parse', 'HEAD');
  writeFileSync(join(linked, 'source.txt'), '未提交代码\n');
  writeFileSync(join(linked, 'specs', 'committed.md'), '未提交规格修订');
  writeFileSync(join(linked, 'specs', 'untracked.md'), '未跟踪规格');
  mkdirSync(join(linked, 'dependencies'));
  writeFileSync(join(linked, 'dependencies', 'local.txt'), '依赖');
  writeFileSync(join(linked, '.env'), '本地环境');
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
  assert.match(plan.branch, /^sofa-worktree-/);
  assert.equal(existsSync(plan.workspacePath), false);
  assert.equal(git(env.main, 'branch', '--list', plan.branch), '');
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.selected), true);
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
  for (const path of ['specs/untracked.md', 'dependencies', '.env'])
    assert.equal(existsSync(join(plan.workspacePath, path)), false);
  assert.equal(git(plan.workspacePath, 'status', '--porcelain'), '');
});

await test('显式提交、分支与相对目录正确；缺失路径按祖先符号链接统一身份', async (t) => {
  const env = environment(t);
  writeFileSync(join(env.main, 'source.txt'), '第二次提交');
  git(env.main, 'commit', '-am', '第二次提交');
  const targets = join(env.directory, 'targets');
  mkdirSync(targets);
  const alias = join(env.directory, 'target-alias');
  symlinkSync(targets, alias);
  const plan = await env.plan('feature/explicit', {
    base: env.initial,
    startupDirectory: join(env.main, 'nested'),
    directory: '../../target-alias/new/tree',
  });
  assert.equal(plan.workspacePath, join(targets, 'new', 'tree'));
  const result = await env.workspaces.materialize(plan);
  assert.equal(result.status, 'ready');
  assert.equal(git(plan.workspacePath, 'rev-parse', 'HEAD'), env.initial);
  assert.equal(
    git(plan.workspacePath, 'branch', '--show-current'),
    'feature/explicit',
  );
  assert.equal(
    (await env.workspaces.inspect(plan.workspacePath)).workspacePath,
    plan.workspacePath,
  );
});

await test('规划拒绝无效起点、分支、已有分支、路径及跨仓库主工作区', async (t) => {
  const env = environment(t);
  const other = join(env.directory, 'other');
  mkdirSync(other);
  git(other, 'init', '-b', 'main');
  const dangling = join(env.directory, 'dangling');
  symlinkSync(join(env.directory, 'missing'), dangling);
  for (const extra of [
    { base: 'missing' },
    { base: '--help' },
    { branch: 'main' },
    { branch: '-bad' },
    { branch: 'HEAD' },
    { branch: '@{-1}' },
    { branch: 'bad..branch' },
    { directory: env.main },
    { directory: dangling },
    { mainWorkspacePath: other },
  ])
    await assert.rejects(env.plan('new', extra), WorkspaceError);
  const unborn = await env.workspaces.plan({
    mode: 'existing',
    startupDirectory: other,
    mainWorkspacePath: other,
  });
  assert.equal(unborn.workspacePath, other);
  await assert.rejects(
    env.workspaces.plan({
      mode: 'new',
      startupDirectory: other,
      mainWorkspacePath: other,
    }),
    WorkspaceError,
  );
});

await test('准备按顺序执行、保存输出及受管记录；创建不修改原工作树', async (t) => {
  const env = environment(t);
  const original = git(env.main, 'status', '--porcelain');
  const plan = await env.plan();
  const result = await env.workspaces.materialize(plan, {
    prepare: [
      [
        process.execPath,
        '-e',
        "require('fs').writeFileSync('prepared.txt', process.cwd()); process.stdout.write('第一步中文'); process.stderr.write('诊断');",
      ],
      [
        process.execPath,
        '-e',
        "process.stdout.write(require('fs').readFileSync('prepared.txt'));",
      ],
    ],
  });
  assert.equal(result.status, 'ready');
  const prepare = result.commands.filter(
    (command) => command.file === process.execPath,
  );
  assert.equal(prepare.length, 2);
  assert.equal(prepare[0]?.stdout, '第一步中文');
  assert.equal(prepare[0]?.stderr, '诊断');
  assert.equal(prepare[1]?.stdout, plan.workspacePath);
  assert.equal(prepare[0]?.result?.status, 'exited');
  const records = listProcessRecords(env.database, '工作区测试');
  assert.ok(records.some((record) => record.kind === 'workspace-git'));
  assert.equal(
    records.filter((record) => record.kind === 'workspace-prepare').length,
    2,
  );
  assert.ok(
    records
      .filter((record) => record.kind !== 'host')
      .every((record) => record.endedAt),
  );
  assert.equal(git(env.main, 'status', '--porcelain'), original);
});

await test('准备非零退出立即停止并保留工作树、分支、业务现场及完整命令结果', async (t) => {
  const env = environment(t);
  const plan = await env.plan();
  const result = await env.workspaces.materialize(plan, {
    prepare: [
      [
        process.execPath,
        '-e',
        "require('fs').writeFileSync('现场.txt', '保留'); process.stdout.write('失败输出'); process.stderr.write('失败原因'); process.exitCode = 7;",
      ],
      [
        process.execPath,
        '-e',
        "require('fs').writeFileSync('不应执行.txt', '错误');",
      ],
    ],
  });
  assert.equal(result.status, 'failed');
  if (result.status !== 'failed') assert.fail('预期准备失败');
  assert.equal(result.stage, 'prepare');
  assert.equal(result.error.path, plan.workspacePath);
  assert.equal(result.error.command?.stdout, '失败输出');
  assert.equal(result.error.command?.stderr, '失败原因');
  const command = result.error.command?.result;
  assert.equal(command?.status, 'exited');
  if (command?.status === 'exited') assert.equal(command.exitCode, 7);
  assert.equal(
    readFileSync(join(plan.workspacePath, '现场.txt'), 'utf8'),
    '保留',
  );
  assert.equal(existsSync(join(plan.workspacePath, '不应执行.txt')), false);
  assert.equal(
    git(plan.workspacePath, 'branch', '--show-current'),
    'feature/test',
  );
});

await test('准备启动失败保留原始错误与退出证据；无效 argv 在创建前拒绝', async (t) => {
  const env = environment(t);
  const plan = await env.plan();
  const result = await env.workspaces.materialize(plan, {
    prepare: [[join(env.directory, 'missing-command')]],
  });
  assert.equal(result.status, 'failed');
  if (result.status !== 'failed') assert.fail('预期准备启动失败');
  assert.equal(result.stage, 'prepare');
  assert.ok(result.error.command?.cause instanceof Error);
  assert.equal(result.error.command?.result?.status, 'not-started');
  assert.equal(existsSync(plan.workspacePath), true);
  const invalid = await env.plan('invalid-prepare');
  const refused = await env.workspaces.materialize(invalid, { prepare: [[]] });
  assert.equal(refused.status, 'failed');
  assert.equal(existsSync(invalid.workspacePath), false);
  assert.equal(git(env.main, 'branch', '--list', 'invalid-prepare'), '');
});

await test('规划后的分支、路径冲突及缺失工作树登记均拒绝覆盖', async (t) => {
  const env = environment(t);
  const branchPlan = await env.plan('raced-branch');
  git(env.main, 'branch', 'raced-branch');
  const branchResult = await env.workspaces.materialize(branchPlan);
  assert.equal(branchResult.status, 'failed');
  assert.equal(existsSync(branchPlan.workspacePath), false);
  const pathPlan = await env.plan('raced-path');
  mkdirSync(pathPlan.workspacePath, { recursive: true });
  writeFileSync(join(pathPlan.workspacePath, 'owned.txt'), '用户内容');
  const pathResult = await env.workspaces.materialize(pathPlan);
  assert.equal(pathResult.status, 'failed');
  assert.equal(
    readFileSync(join(pathPlan.workspacePath, 'owned.txt'), 'utf8'),
    '用户内容',
  );
  const stale = env.linked();
  rmSync(stale, { recursive: true, force: true });
  await assert.rejects(
    env.plan('stale', { directory: stale }),
    /已有工作树登记/,
  );
});

await test('实际 Git 创建失败不执行准备，保留 Git 已形成的分支与现场', async (t) => {
  const env = environment(t);
  const plan = await env.plan('git-failure');
  // Git 创建新分支后发现缺失对象，失败时不可自动删除该分支。
  const blob = git(env.main, 'rev-parse', 'HEAD:source.txt');
  rmSync(join(env.main, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
  const result = await env.workspaces.materialize(plan, {
    prepare: [
      [
        process.execPath,
        '-e',
        "require('fs').writeFileSync('不应执行', '错误');",
      ],
    ],
  });
  assert.equal(result.status, 'failed');
  if (result.status !== 'failed') assert.fail('预期 Git 创建失败');
  assert.equal(result.stage, 'create');
  assert.equal(result.error.command?.args[0], 'worktree');
  assert.ok(result.error.command?.stderr);
  assert.equal(
    result.commands.some((command) => command.file === process.execPath),
    false,
  );
  assert.ok(git(env.main, 'branch', '--list', 'git-failure'));
});

await test('新树准备超时或取消时停止后续命令并保留现场', async (t) => {
  const env = environment(t);
  for (const mode of ['timeout', 'abort'] as const) {
    const plan = await env.plan(`stop-${mode}`);
    const controller = new AbortController();
    const timer =
      mode === 'abort'
        ? setInterval(() => {
            if (existsSync(join(plan.workspacePath, 'ready')))
              controller.abort('取消准备');
          }, 10)
        : undefined;
    try {
      const result = await env.workspaces.materialize(plan, {
        timeoutMs: 1000,
        signal: controller.signal,
        prepare: [
          [
            process.execPath,
            '-e',
            "require('fs').writeFileSync('ready', '保留'); setInterval(() => {}, 1000);",
          ],
          [
            process.execPath,
            '-e',
            "require('fs').writeFileSync('不应执行', '错误');",
          ],
        ],
      });
      assert.equal(result.status, 'failed');
      if (result.status !== 'failed') assert.fail('预期停止准备');
      assert.equal(result.stage, 'prepare');
      assert.equal(
        result.error.command?.result?.stopReason,
        mode === 'timeout' ? 'timeout' : 'aborted',
      );
      assert.equal(existsSync(join(plan.workspacePath, 'ready')), true);
      assert.equal(existsSync(join(plan.workspacePath, '不应执行')), false);
    } finally {
      clearInterval(timer);
    }
  }
});

await test('父进程 Git 定位环境不会改变所选仓库身份；生成计划不允许复制伪造', async (t) => {
  const env = environment(t);
  const previous = process.env.GIT_DIR;
  process.env.GIT_DIR = join(env.directory, 'missing-git');
  try {
    assert.equal(
      (await env.workspaces.inspect(env.main)).workspacePath,
      env.main,
    );
  } finally {
    if (previous === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = previous;
  }
  const plan = await env.plan();
  await assert.rejects(env.workspaces.materialize({ ...plan }), /原始计划/);
  const another = createWorkspaces({ processes: env.scope });
  await assert.rejects(another.materialize(plan), /原始计划/);
});

await test('规划拒绝分支前缀冲突，自动名称不受已有 sofa 分支影响', async (t) => {
  const env = environment(t);
  git(env.main, 'branch', 'sofa');
  git(env.main, 'branch', 'feature/child');
  await assert.rejects(env.plan('sofa/child'), /分支已存在/);
  await assert.rejects(env.plan('feature'), /分支已存在/);
  const first = await env.workspaces.plan({
    mode: 'new',
    startupDirectory: env.main,
    mainWorkspacePath: env.main,
  });
  const second = await env.workspaces.plan({
    mode: 'new',
    startupDirectory: env.main,
    mainWorkspacePath: env.main,
  });
  assert.notEqual(first.workspacePath, second.workspacePath);
  assert.equal(existsSync(first.workspacePath), false);
  assert.equal(existsSync(second.workspacePath), false);
});

await test('规划后祖先符号链接变化及已有工作树根变化不能改变执行身份', async (t) => {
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
  const linked = env.linked();
  const existing = await env.workspaces.plan({
    mode: 'existing',
    startupDirectory: linked,
    mainWorkspacePath: env.main,
  });
  rmSync(linked, { recursive: true, force: true });
  symlinkSync(join(env.main, 'nested'), linked);
  assert.equal((await env.workspaces.materialize(existing)).status, 'failed');
});
