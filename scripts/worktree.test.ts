import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorktree } from '../dist/modules/worktree/index.js';
import { loadConfiguration } from '../dist/modules/settings/index.js';
import { backgroundReady, config, object, setup } from './fixtures/harness.ts';

function creation(
  f: ReturnType<typeof setup>,
  mode = 'normal',
  project = '商城',
) {
  copyFileSync(
    new URL('./fixtures/worktree-create.ts', import.meta.url),
    join(f.checkout, 'create.ts'),
  );
  f.git('add', 'create.ts');
  config(f, {
    project,
    worktree: {
      create: {
        command: process.execPath,
        args: ['create.ts', '{branch}', '{path}', mode],
      },
    },
  });
}

await test('配置只接受完整且各出现一次的分支与路径占位符', (t) => {
  const f = setup(t, []);
  creation(f);
  assert.deepEqual(loadConfiguration(f.checkout).worktree?.create?.args, [
    'create.ts',
    '{branch}',
    '{path}',
    'normal',
  ]);
  for (const args of [
    undefined,
    [],
    ['{branch}'],
    ['{path}'],
    ['{branch}', '{branch}', '{path}'],
    ['prefix-{branch}', '{path}'],
    ['{branch}', '{path}/suffix'],
    ['{branch}', '{path}', '{unknown}'],
    ['{branch}', '{path}', '{unknown'],
    ['{branch}', '{path}', 'bad{branch'],
  ]) {
    config(f, { worktree: { create: { command: 'node', args } } });
    assert.throws(() => loadConfiguration(f.checkout), /worktree.create.args/);
  }
  config(f, {
    worktree: {
      create: {
        command: 'node',
        args: ['--payload', '{"mode":"fast"}', '{branch}', '{path}'],
      },
    },
  });
  assert.deepEqual(loadConfiguration(f.checkout).worktree?.create?.args, [
    '--payload',
    '{"mode":"fast"}',
    '{branch}',
    '{path}',
  ]);
  config(f, { worktree: { afterCreate: { command: 'node' } } });
  assert.throws(
    () => loadConfiguration(f.checkout),
    /worktree.afterCreate.*未知字段/,
  );
});

await test('项目命令独立可运行，CLI 从来源调用并在新树中继续工作流', (t) => {
  const f = setup(t, [
    { role: 'scout', output: { summary: '调查', findings: [] } },
  ]);
  creation(f);
  const source = realpathSync(f.checkout);
  const independent = join(f.root, '独立 工作树');
  execFileSync(
    process.execPath,
    [join(source, 'create.ts'), 'independent', independent],
    {
      cwd: source,
      env: f.env,
    },
  );
  assert.equal(
    f.git('-C', independent, 'branch', '--show-current'),
    'independent',
  );
  const target = join(realpathSync(f.root), '商城-worktrees/feature/cli');
  const created = f.run('worktree', 'create', 'feature/cli', '--cwd', source);
  assert.equal(created.code, 0, created.stderr);
  assert.equal(created.data.status, 'ready');
  assert.equal(created.data.path, target);
  assert.equal(created.data.source, source);
  assert.equal(created.data.head, f.base);
  assert.equal(f.git('-C', target, 'branch', '--show-current'), 'feature/cli');
  assert.deepEqual(
    JSON.parse(readFileSync(join(target, 'create-report.json'), 'utf8')),
    {
      cwd: source,
      branch: 'feature/cli',
      path: target,
      mode: 'normal',
      marker: '初始文档\n',
    },
  );
  assert.equal(existsSync(join(f.home, '.sofa')), false);
  const run = f.run('scout', '调查新工作树', '--cwd', target);
  assert.equal(run.code, 0, run.stderr);
  const detail = f.run('show', String(run.data.runId));
  assert.equal(detail.data.checkout, target);
  assert.equal(detail.data.project, '商城');
});

await test('来源可有改动与已有分支，项目命令决定 Git 策略', async (t) => {
  const f = setup(t, []);
  creation(f);
  f.git('branch', 'existing');
  writeFileSync(join(f.checkout, 'README.md'), '未提交的来源改动');
  const result = await createWorktree({
    directory: f.checkout,
    branch: 'existing',
  });
  assert.equal(result.status, 'ready');
  assert.equal(
    f.git('-C', result.path, 'branch', '--show-current'),
    'existing',
  );
  assert.equal(
    readFileSync(join(f.checkout, 'README.md'), 'utf8'),
    '未提交的来源改动',
  );
});

await test('子树仍以主树定位默认目标，显式相对路径从来源解析', async (t) => {
  const f = setup(t, []);
  creation(f);
  const child = join(f.root, 'child');
  f.git('worktree', 'add', '-qb', 'child', child);
  const defaultTarget = join(
    realpathSync(f.root),
    '商城-worktrees/feature/child',
  );
  const first = await createWorktree({
    directory: child,
    branch: 'feature/child',
  });
  assert.equal(first.path, defaultTarget);
  assert.equal(first.source, realpathSync(child));
  assert.equal(first.mainWorktree, realpathSync(f.checkout));
  const second = await createWorktree({
    directory: child,
    branch: 'feature/custom',
    path: '../自定 位置/中文',
  });
  assert.equal(second.path, join(realpathSync(f.root), '自定 位置/中文'));
});

await test('缺少创建命令或项目标识时，显式目标也不能创建', async (t) => {
  const f = setup(t, []);
  config(f, { project: '商城' });
  await assert.rejects(
    createWorktree({ directory: f.checkout, branch: 'missing' }),
    /worktree.create/,
  );
  creation(f);
  config(f, { project: null });
  await assert.rejects(
    createWorktree({
      directory: f.checkout,
      branch: 'missing',
      path: '../target',
    }),
    /project/,
  );
  config(f, { project: '团队/商城' });
  await assert.rejects(
    createWorktree({ directory: f.checkout, branch: 'missing' }),
    /--path/,
  );
  assert.equal(existsSync(join(f.root, 'target')), false);
});

await test('项目命令失败保留现场并报告步骤、目标和进程诊断', async (t) => {
  const f = setup(t, []);
  creation(f, 'fail');
  const target = join(realpathSync(f.root), '商城-worktrees/failed');
  await assert.rejects(
    createWorktree({ directory: f.checkout, branch: 'failed' }),
    (cause: unknown) => {
      assert.ok(cause instanceof Error);
      assert.match(cause.message, /worktree.create/);
      assert.ok(cause.message.includes(target));
      assert.match(cause.message, /退出状态 23/);
      assert.match(cause.message, /项目准备失败/);
      return true;
    },
  );
  assert.equal(readFileSync(join(target, 'partial.txt'), 'utf8'), '保留');
  assert.equal(f.git('-C', target, 'branch', '--show-current'), 'failed');
});

await test('取消后等待项目命令及其后代收尾，不再继续写入', async (t) => {
  const f = setup(t, []);
  creation(f, 'wait');
  const target = join(realpathSync(f.root), '商城-worktrees/wait');
  const controller = new AbortController();
  const pending = createWorktree({
    directory: f.checkout,
    branch: 'wait',
    signal: controller.signal,
  });
  await backgroundReady(() => existsSync(join(target, 'waiting.txt')));
  controller.abort();
  await assert.rejects(
    pending,
    /worktree.create.*取消|worktree.create.*SIGTERM/,
  );
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(existsSync(join(target, 'late.txt')), false);
  assert.equal(existsSync(join(target, 'sofa.json')), true);
});

await test('结果核对拒绝未登记、错误仓库及错误分支，保留现场', async (t) => {
  for (const mode of ['unregistered', 'other-repo', 'wrong-branch']) {
    const f = setup(t, []);
    creation(f, mode);
    const target = join(realpathSync(f.root), '商城-worktrees/check');
    await assert.rejects(
      createWorktree({ directory: f.checkout, branch: 'check' }),
      (cause: unknown) => {
        assert.ok(cause instanceof Error);
        assert.match(cause.message, /结果核对失败/);
        assert.ok(cause.message.includes(target));
        return true;
      },
    );
    assert.equal(existsSync(target), true);
  }
});

await test('已有目标配置保留并校验项目；本地忽略配置在缺失时复制', async (t) => {
  const f = setup(t, []);
  creation(f, 'wrong-project');
  const target = join(realpathSync(f.root), '商城-worktrees/wrong');
  await assert.rejects(
    createWorktree({ directory: f.checkout, branch: 'wrong' }),
    /配置准备或校验失败.*project/,
  );
  assert.equal(
    object(
      JSON.parse(readFileSync(join(target, 'sofa.json'), 'utf8')) as unknown,
    ).project,
    '另一个项目',
  );

  const local = setup(t, []);
  creation(local, 'missing-config');
  local.git('rm', '--cached', 'sofa.json');
  writeFileSync(join(local.checkout, '.gitignore'), '/sofa.json\n');
  local.git('add', '.gitignore');
  local.git('commit', '-qm', '采用本地配置');
  const copied = await createWorktree({
    directory: local.checkout,
    branch: 'local',
  });
  assert.deepEqual(
    readFileSync(join(copied.path, 'sofa.json')),
    readFileSync(join(local.checkout, 'sofa.json')),
  );
});

await test('跟踪配置缺失时拒绝就绪，不覆盖项目命令的结果', async (t) => {
  const f = setup(t, []);
  creation(f, 'missing-config');
  const target = join(realpathSync(f.root), '商城-worktrees/missing');
  await assert.rejects(
    createWorktree({ directory: f.checkout, branch: 'missing' }),
    /配置准备或校验失败.*目标缺少 sofa.json/,
  );
  assert.equal(existsSync(target), true);
  assert.equal(existsSync(join(target, 'sofa.json')), false);
});

await test('显式路径经符号链接父目录时传入规范化后的绝对目标', async (t) => {
  const f = setup(t, []);
  creation(f);
  const parent = join(f.root, '实际位置');
  mkdirSync(parent);
  const alias = join(f.root, '别名');
  symlinkSync(parent, alias);
  const result = await createWorktree({
    directory: f.checkout,
    branch: 'alias',
    path: join(alias, '新树'),
  });
  assert.equal(result.path, join(realpathSync(parent), '新树'));
  assert.equal(
    object(
      JSON.parse(
        readFileSync(join(result.path, 'create-report.json'), 'utf8'),
      ) as unknown,
    ).path,
    result.path,
  );
});

await test('项目命令无法启动时报告目标和启动诊断', async (t) => {
  const f = setup(t, []);
  creation(f);
  config(f, {
    worktree: {
      create: {
        command: join(f.root, '不存在的命令'),
        args: ['{branch}', '{path}'],
      },
    },
  });
  const target = join(realpathSync(f.root), '商城-worktrees/missing-command');
  await assert.rejects(
    createWorktree({ directory: f.checkout, branch: 'missing-command' }),
    (cause: unknown) => {
      assert.ok(cause instanceof Error);
      assert.match(cause.message, /worktree.create.*ENOENT/);
      assert.ok(cause.message.includes(target));
      return true;
    },
  );
  assert.equal(existsSync(target), false);
});

await test('复制本地配置失败时报告步骤并保留目标工作树', async (t) => {
  const f = setup(t, []);
  creation(f, 'copy-fail');
  f.git('rm', '--cached', 'sofa.json');
  writeFileSync(join(f.checkout, '.gitignore'), '/sofa.json\n');
  f.git('add', '.gitignore');
  f.git('commit', '-qm', '采用本地配置');
  const target = join(realpathSync(f.root), '商城-worktrees/copy-fail');
  await assert.rejects(
    createWorktree({ directory: f.checkout, branch: 'copy-fail' }),
    (cause: unknown) => {
      assert.ok(cause instanceof Error);
      assert.match(cause.message, /配置准备或校验失败/);
      assert.ok(cause.message.includes(target));
      assert.match(cause.message, /ENOENT/);
      return true;
    },
  );
  assert.equal(f.git('-C', target, 'branch', '--show-current'), 'copy-fail');
  assert.equal(existsSync(join(target, 'sofa.json')), false);
});
