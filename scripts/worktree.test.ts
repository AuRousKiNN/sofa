import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorktree } from '../dist/modules/worktree/index.js';
import { loadConfiguration } from '../dist/modules/settings/index.js';
import { config, setup } from './fixtures/harness.ts';

function gitState(f: ReturnType<typeof setup>) {
  return {
    head: f.git('rev-parse', 'HEAD'),
    refs: f.git('show-ref', '--heads'),
    worktrees: f.git('worktree', 'list', '--porcelain'),
    status: f.git('status', '--porcelain'),
  };
}

function initialization(f: ReturnType<typeof setup>, args: string[] = []) {
  copyFileSync(
    new URL('./fixtures/worktree-init.ts', import.meta.url),
    join(f.checkout, 'initialize.ts'),
  );
  writeFileSync(join(f.checkout, '.gitignore'), '/main-marker.txt\n');
  writeFileSync(join(f.checkout, 'main-marker.txt'), '主树环境标记');
  f.git('add', 'initialize.ts', '.gitignore');
  config(f, {
    project: '商城',
    worktree: {
      afterCreate: {
        command: process.execPath,
        args: ['initialize.ts', ...args],
      },
    },
  });
}

await test('配置接受可选的工作树初始化命令，省略参数时使用空数组', (t) => {
  const f = setup(t, []);
  for (const args of [undefined, ['含 空格', '', '$(literal)']]) {
    config(f, {
      worktree: { afterCreate: { command: 'node', ...(args ? { args } : {}) } },
    });
    assert.deepEqual(loadConfiguration(f.checkout).worktree, {
      afterCreate: { command: 'node', args: args ?? [] },
    });
  }
});

await test('无效初始化配置在创建前拒绝，不留下分支或工作树', async (t) => {
  const f = setup(t, []);
  for (const [worktree, message] of [
    [
      { afterCreate: { command: 'node', args: null } },
      /worktree.afterCreate.args/,
    ],
    [null, /worktree.*对象/],
    [[], /worktree.*对象/],
    [{ unknown: true }, /worktree.unknown.*未知字段/],
    [{ afterCreate: null }, /worktree.afterCreate.*对象/],
    [{ afterCreate: {} }, /worktree.afterCreate.command/],
    [{ afterCreate: { command: ' ' } }, /worktree.afterCreate.command/],
    [{ afterCreate: { command: 1 } }, /worktree.afterCreate.command/],
    [{ afterCreate: { command: 'node\0bad' } }, /worktree.afterCreate.command/],
    [
      { afterCreate: { command: 'node', args: 'one two' } },
      /worktree.afterCreate.args/,
    ],
    [
      { afterCreate: { command: 'node', args: [1] } },
      /worktree.afterCreate.args/,
    ],
    [
      { afterCreate: { command: 'node', args: ['bad\0arg'] } },
      /worktree.afterCreate.args/,
    ],
    [
      { afterCreate: { command: 'node', cwd: '.' } },
      /worktree.afterCreate.cwd.*未知字段/,
    ],
  ] as const) {
    config(f, { project: '商城', worktree });
    const before = gitState(f);
    await assert.rejects(
      createWorktree({ directory: f.checkout, branch: 'feature/invalid-init' }),
      message,
    );
    assert.deepEqual(gitState(f), before);
    assert.equal(existsSync(join(f.root, '商城-worktrees')), false);
  }
});

await test('Git 和跟踪配置就绪后在新树初始化一次，完整传入参数和绝对路径', async (t) => {
  const f = setup(t, []);
  initialization(f, ['含 空格', '', '$(literal)', '中文参数']);
  const result = await createWorktree({
    directory: f.checkout,
    branch: 'feature/init',
  });
  assert.equal(result.status, 'ready');
  const report = readFileSync(join(result.path, 'initialized.json'), 'utf8');
  assert.deepEqual(JSON.parse(report), {
    cwd: result.path,
    source: realpathSync(f.checkout),
    mainWorktree: realpathSync(f.checkout),
    path: result.path,
    args: ['含 空格', '', '$(literal)', '中文参数'],
    project: '商城',
    marker: '主树环境标记',
    inheritedPath: true,
  });
  assert.equal(
    readFileSync(join(result.path, 'init-events.jsonl'), 'utf8'),
    report + '\n',
  );
  assert.equal(
    f.git('-C', result.path, 'branch', '--show-current'),
    'feature/init',
  );
  assert.equal(f.git('-C', result.path, 'rev-parse', 'HEAD'), f.base);
  assert.equal(f.git('status', '--porcelain'), '');
});

await test('初始化中途失败报告步骤、目标及退出状态，保留新树、分支和中间产物', async (t) => {
  const f = setup(t, []);
  initialization(f, ['--fail']);
  const before = gitState(f);
  const target = join(realpathSync(f.root), '商城-worktrees/feature/failed');
  await assert.rejects(
    createWorktree({ directory: f.checkout, branch: 'feature/failed' }),
    (cause: unknown) => {
      assert.ok(cause instanceof Error);
      assert.match(cause.message, /项目初始化失败.*worktree.afterCreate/);
      assert.ok(cause.message.includes(target));
      assert.match(cause.message, /退出状态.*23/);
      assert.match(cause.message, /复制环境后初始化失败/);
      assert.match(cause.message, /已保留工作树和分支 feature\/failed/);
      return true;
    },
  );
  assert.equal(f.git('rev-parse', 'feature/failed'), f.base);
  assert.equal(
    f.git('-C', target, 'branch', '--show-current'),
    'feature/failed',
  );
  assert.ok(f.git('worktree', 'list', '--porcelain').includes(target));
  assert.equal(f.git('rev-parse', 'HEAD'), before.head);
  assert.equal(f.git('status', '--porcelain'), before.status);
  assert.deepEqual(
    readFileSync(join(target, 'sofa.json')),
    readFileSync(join(f.checkout, 'sofa.json')),
  );
  assert.equal(
    readFileSync(join(target, '.env.local'), 'utf8'),
    '主树环境标记',
  );
  assert.equal(existsSync(join(target, 'initialized.json')), false);
  assert.equal(
    readFileSync(join(target, 'init-events.jsonl'), 'utf8').trim().split('\n')
      .length,
    1,
  );
});

await test('初始化命令无法启动或被信号终止时明确失败，保留已准备的工作树', async (t) => {
  const f = setup(t, []);
  for (const [branch, afterCreate, message] of [
    ['missing', { command: join(f.root, '不存在的命令') }, /ENOENT/],
    [
      'signal',
      {
        command: process.execPath,
        args: ['-e', 'process.kill(process.pid, "SIGTERM")'],
      },
      /SIGTERM/,
    ],
  ] as const) {
    config(f, { project: '商城', worktree: { afterCreate } });
    const target = join(realpathSync(f.root), `商城-worktrees/${branch}`);
    await assert.rejects(
      createWorktree({ directory: f.checkout, branch }),
      (cause: unknown) => {
        assert.ok(cause instanceof Error);
        assert.match(cause.message, /项目初始化失败/);
        assert.ok(cause.message.includes(target));
        assert.match(cause.message, /退出状态 不可用/);
        assert.match(cause.message, message);
        return true;
      },
    );
    assert.equal(f.git('-C', target, 'branch', '--show-current'), branch);
    assert.equal(f.git('-C', target, 'rev-parse', 'HEAD'), f.base);
    assert.deepEqual(
      readFileSync(join(target, 'sofa.json')),
      readFileSync(join(f.checkout, 'sofa.json')),
    );
    assert.equal(f.git('status', '--porcelain'), '');
  }
});

await test('从主工作树当前 HEAD 创建分层分支，默认目录保留项目名及跟踪配置', async (t) => {
  const f = setup(t, []);
  config(f, { project: '商城 项目', worktree: {} });
  const target = join(
    realpathSync(f.root),
    '商城 项目-worktrees/feature/login',
  );
  const result = await createWorktree({
    directory: f.checkout,
    branch: 'feature/login',
  });
  assert.equal(result.path, target);
  assert.equal(f.git('rev-parse', 'feature/login'), f.base);
  assert.equal(f.git('-C', target, 'rev-parse', 'HEAD'), f.base);
  assert.equal(
    f.git('-C', target, 'branch', '--show-current'),
    'feature/login',
  );
  assert.deepEqual(
    readFileSync(join(target, 'sofa.json')),
    readFileSync(join(f.checkout, 'sofa.json')),
  );
  assert.equal(f.git('-C', target, 'status', '--porcelain'), '');
  assert.equal(f.git('status', '--porcelain'), '');
});

await test('暂存、未暂存、删除及普通未跟踪文件使创建在前置检查失败且不改变 Git 状态', async (t) => {
  for (const dirty of ['modified', 'staged', 'deleted', 'untracked']) {
    const f = setup(t, []);
    config(f, { project: '商城' });
    if (dirty === 'deleted') rmSync(join(f.checkout, 'README.md'));
    else if (dirty === 'untracked')
      writeFileSync(join(f.checkout, '未跟踪.txt'), '保留');
    else writeFileSync(join(f.checkout, 'README.md'), '已有修改');
    if (dirty === 'staged') f.git('add', 'README.md');
    const before = gitState(f);
    await assert.rejects(
      createWorktree({ directory: f.checkout, branch: 'feature/dirty' }),
      /工作区不干净/,
    );
    assert.deepEqual(gitState(f), before);
    assert.equal(existsSync(join(f.root, '商城-worktrees')), false);
  }
});

await test('从子工作树 HEAD 创建，以主树定位默认目录并完整复制来源忽略的本地配置', async (t) => {
  const f = setup(t, []);
  initialization(f, ['子树 参数']);
  config(f, { project: '主树项目', defaults: { fast: true } });
  const local =
    readFileSync(join(f.checkout, 'sofa.json'), 'utf8').replace(
      '主树项目',
      '子树项目',
    ) + '\n\n';
  f.git('rm', '--cached', 'sofa.json');
  writeFileSync(
    join(f.checkout, '.gitignore'),
    '/sofa.json\n/main-marker.txt\n',
  );
  f.git('add', '.gitignore');
  f.git('commit', '-qm', '采用本地配置');
  const mainHead = f.git('rev-parse', 'HEAD');
  const source = join(realpathSync(f.root), 'another/child');
  f.git('worktree', 'add', '-qb', 'child', source);
  writeFileSync(join(source, 'sofa.json'), local);
  writeFileSync(join(source, 'README.md'), '子树上的独立提交');
  f.git('-C', source, 'commit', '-qam', '子树基线');
  const sourceHead = f.git('-C', source, 'rev-parse', 'HEAD');
  assert.notEqual(sourceHead, mainHead);
  const result = await createWorktree({
    directory: source,
    branch: 'feature/child',
  });
  const target = join(realpathSync(f.root), '子树项目-worktrees/feature/child');
  assert.equal(result.path, target);
  assert.equal(result.source, source);
  assert.equal(result.mainWorktree, realpathSync(f.checkout));
  assert.equal(f.git('-C', target, 'rev-parse', 'HEAD'), sourceHead);
  assert.equal(f.git('rev-parse', 'feature/child'), sourceHead);
  assert.equal(
    readFileSync(join(target, 'README.md'), 'utf8'),
    '子树上的独立提交',
  );
  assert.equal(readFileSync(join(target, 'sofa.json'), 'utf8'), local);
  const report = readFileSync(join(target, 'initialized.json'), 'utf8');
  assert.deepEqual(JSON.parse(report), {
    cwd: target,
    source,
    mainWorktree: realpathSync(f.checkout),
    path: target,
    args: ['子树 参数'],
    project: '子树项目',
    marker: '主树环境标记',
    inheritedPath: true,
  });
  assert.equal(
    readFileSync(join(target, 'init-events.jsonl'), 'utf8'),
    report + '\n',
  );
  assert.equal(f.git('-C', source, 'status', '--porcelain'), '');
  assert.equal(
    readFileSync(join(f.checkout, 'sofa.json'), 'utf8').includes('主树项目'),
    true,
  );
});

await test('含斜杠项目要求显式路径，支持绝对路径及相对来源工作区的路径', async (t) => {
  const f = setup(t, []);
  config(f, { project: '团队/商城' });
  const before = gitState(f);
  await assert.rejects(
    createWorktree({ directory: f.checkout, branch: 'feature/default' }),
    /project.*斜杠.*--path/,
  );
  assert.deepEqual(gitState(f), before);
  for (const [branch, path, name] of [
    [
      'feature/absolute',
      join(realpathSync(f.root), '自定 位置/absolute'),
      'absolute',
    ],
    ['feature/relative', '../自定 位置/relative', 'relative'],
  ] as const) {
    const result = await createWorktree({
      directory: f.checkout,
      branch,
      path,
    });
    const target = join(realpathSync(f.root), '自定 位置', name);
    assert.equal(result.path, target);
    assert.equal(f.git('-C', target, 'rev-parse', 'HEAD'), f.base);
    assert.deepEqual(
      readFileSync(join(target, 'sofa.json')),
      readFileSync(join(f.checkout, 'sofa.json')),
    );
  }
});

await test('默认位置不可用或显式目标无效时给出前置诊断，不留下分支或工作树', async (t) => {
  for (const scenario of [
    'parent-file',
    'target-file',
    'occupied',
    'dangling',
    'registered',
    'unwritable',
    'empty-path',
  ]) {
    const f = setup(t, []);
    config(f, { project: '商城' });
    const container = join(realpathSync(f.root), '商城-worktrees');
    const target = join(container, 'feature/new');
    if (scenario === 'parent-file') writeFileSync(container, '原文件');
    else if (scenario === 'dangling')
      symlinkSync(join(f.root, 'missing'), container);
    else if (scenario === 'target-file') {
      mkdirSync(join(container, 'feature'), { recursive: true });
      writeFileSync(target, '原文件');
    } else if (scenario === 'occupied') {
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, '保留.txt'), '原内容');
    } else if (scenario === 'registered') {
      f.git('worktree', 'add', '-qb', 'registered', target);
      rmSync(target, { recursive: true });
    } else if (scenario === 'unwritable') {
      mkdirSync(container);
      chmodSync(container, 0o500);
    }
    const before = gitState(f);
    try {
      await assert.rejects(
        createWorktree({
          directory: f.checkout,
          branch: 'feature/new',
          ...(scenario === 'empty-path' ? { path: '' } : {}),
        }),
        /目标.*不可用/,
        scenario,
      );
      assert.deepEqual(gitState(f), before, scenario);
      if (scenario === 'occupied')
        assert.equal(readFileSync(join(target, '保留.txt'), 'utf8'), '原内容');
      else if (scenario === 'parent-file')
        assert.equal(readFileSync(container, 'utf8'), '原文件');
      else if (scenario === 'target-file')
        assert.equal(readFileSync(target, 'utf8'), '原文件');
      else assert.equal(existsSync(target), false, scenario);
    } finally {
      if (scenario === 'unwritable') chmodSync(container, 0o700);
    }
  }
});

await test('忽略大小写时拒绝已登记但目录丢失的目标别名，不留下新分支或工作树', async (t) => {
  const f = setup(t, []);
  config(f, { project: '商城' });
  f.git('config', 'core.ignorecase', 'true');
  const registered = join(realpathSync(f.root), 'parent/foo');
  const target = join(realpathSync(f.root), 'parent/FOO');
  f.git('worktree', 'add', '-qb', 'registered', registered);
  rmSync(registered, { recursive: true });
  const before = gitState(f);
  const failure = await createWorktree({
    directory: f.checkout,
    branch: 'feature/alias',
    path: target,
  }).catch((cause: unknown) => cause);
  assert.deepEqual(gitState(f), before);
  assert.match(String(failure), /目标.*不可用/);
  assert.equal(existsSync(registered), false);
  assert.equal(existsSync(target), false);
});

await test('路径比较遵循仓库设置，区分大小写时允许不同拼写的未占用目标', async (t) => {
  const f = setup(t, []);
  config(f, { project: '商城' });
  f.git('config', 'core.ignorecase', 'false');
  const registered = join(realpathSync(f.root), 'parent/foo');
  const target = join(realpathSync(f.root), 'parent/FOO');
  f.git('worktree', 'add', '-qb', 'registered', registered);
  rmSync(registered, { recursive: true });
  const result = await createWorktree({
    directory: f.checkout,
    branch: 'feature/distinct',
    path: target,
  });
  assert.equal(result.path, target);
  assert.equal(
    f.git('-C', target, 'branch', '--show-current'),
    'feature/distinct',
  );
  assert.equal(f.git('-C', target, 'rev-parse', 'HEAD'), f.base);
  assert.deepEqual(
    readFileSync(join(target, 'sofa.json')),
    readFileSync(join(f.checkout, 'sofa.json')),
  );
});

await test('已有分支、分支层级冲突及无效分支名在创建前拒绝', async (t) => {
  const f = setup(t, []);
  config(f, { project: '商城' });
  f.git('branch', 'taken');
  f.git('branch', 'parent/child');
  const before = gitState(f);
  for (const [branch, message] of [
    ['taken', /分支.*已存在/],
    ['taken/child', /分支.*冲突/],
    ['parent', /分支.*冲突/],
    ...[
      '',
      '../escape',
      '-force',
      'HEAD',
      '@{-1}',
      'a//b',
      'bad.lock',
      'bad\0name',
    ].map((branch) => [branch, /分支名无效/] as const),
  ] as const) {
    await assert.rejects(
      createWorktree({ directory: f.checkout, branch }),
      message,
    );
    assert.deepEqual(gitState(f), before, branch);
    assert.equal(existsSync(join(f.root, '商城-worktrees')), false);
  }
});

await test('缺失或无效项目配置在创建前失败，不改变来源或登记新的工作树', async (t) => {
  for (const project of [undefined, null, '', ' 商城', 42]) {
    const f = setup(t, []);
    config(f, { project });
    const before = gitState(f);
    const original = readFileSync(join(f.checkout, 'sofa.json'));
    await assert.rejects(
      createWorktree({ directory: f.checkout, branch: 'feature/config' }),
      /project/,
    );
    assert.deepEqual(gitState(f), before);
    assert.deepEqual(readFileSync(join(f.checkout, 'sofa.json')), original);
  }
  const f = setup(t, []);
  f.git('rm', 'sofa.json');
  f.git('commit', '-qm', '尚无项目配置');
  const before = gitState(f);
  await assert.rejects(
    createWorktree({ directory: f.checkout, branch: 'feature/config' }),
    /无法读取.*sofa.json/,
  );
  assert.deepEqual(gitState(f), before);
});

await test('CLI 声明项目、创建并初始化新树，用户随后启动工作流并查询结果', (t) => {
  const f = setup(t, []);
  initialization(f, ['CLI 参数']);
  const target = join(realpathSync(f.root), '商城-worktrees/feature/cli');
  const created = f.run('worktree', 'create', 'feature/cli');
  assert.equal(created.code, 0, created.stderr);
  assert.equal(created.data.status, 'ready');
  assert.equal(created.data.path, target);
  assert.equal(created.data.source, realpathSync(f.checkout));
  assert.equal(f.git('-C', target, 'rev-parse', 'HEAD'), f.base);
  assert.equal(f.git('-C', target, 'branch', '--show-current'), 'feature/cli');
  assert.deepEqual(
    JSON.parse(readFileSync(join(target, 'initialized.json'), 'utf8')),
    {
      cwd: target,
      source: realpathSync(f.checkout),
      mainWorktree: realpathSync(f.checkout),
      path: target,
      args: ['CLI 参数'],
      project: '商城',
      marker: '主树环境标记',
      inheritedPath: true,
    },
  );
  assert.equal(
    readFileSync(join(target, '.env.local'), 'utf8'),
    '主树环境标记',
  );
  assert.equal(existsSync(join(f.home, '.sofa')), false);
  assert.equal(readFileSync(f.trace, 'utf8'), '');
  const run = f.run('quality', '--cwd', target);
  assert.equal(run.code, 0, run.stderr);
  const detail = f.run('show', String(run.data.runId));
  assert.equal(detail.code, 0, detail.stderr);
  assert.equal(detail.data.checkout, target);
  assert.equal(detail.data.project, '商城');
  assert.equal(detail.data.status, 'completed');
  const listed = f.run('runs', '--cwd', target);
  assert.equal(listed.code, 0, listed.stderr);
  assert.ok(JSON.stringify(listed.raw).includes(String(run.data.runId)));
});
