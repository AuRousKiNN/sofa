import assert from 'node:assert/strict';
import { cp, mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { scenarios } from '../support/environment.js';
import { openDatabase } from '../../src/modules/storage/index.js';
import { getRunDetails } from '../../src/modules/runs/index.js';

const scenario = scenarios(async (env) => {
  await env.initialize();
});

function ids(output: string): string[] {
  return output
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => line.split('\t')[0] ?? '');
}

scenario(
  '运行列表按项目隔离、关联树共享，项目外和 all 查询全部且时间倒序',
  async (env) => {
    assert.equal((await env.cli(['runs', 'list'])).stdout.trim(), '未发现运行');
    assert.equal(
      (await env.cli(['runs', 'list'], 0, env.home)).stdout.trim(),
      '未发现运行',
    );
    const other = join(env.state, 'other');
    await cp(env.repo, other, { recursive: true });
    await env.cli(['project', 'init', '--new-identity'], 0, other);
    await env.cli([
      'run',
      'global:quality',
      '项目一',
      '--run-id',
      'project-one',
    ]);
    const tree = join(env.state, 'linked');
    await env.cli([
      'run',
      'global:quality',
      '关联树',
      '--new-worktree',
      '--branch',
      'query-tree',
      '--worktree-dir',
      tree,
      '--run-id',
      'linked-tree',
    ]);
    await env.cli(
      ['run', 'global:quality', '项目二', '--run-id', 'project-two'],
      0,
      other,
    );
    const current = ['linked-tree', 'project-one'];
    const all = ['project-two', ...current];
    for (const cwd of [env.repo, tree]) {
      assert.deepEqual(
        ids((await env.cli(['runs', 'list'], 0, cwd)).stdout),
        current,
      );
    }
    assert.deepEqual(ids((await env.cli(['runs', 'list'], 0, other)).stdout), [
      'project-two',
    ]);
    assert.deepEqual(
      ids((await env.cli(['runs', 'list'], 0, env.home)).stdout),
      all,
    );
    for (const cwd of [env.repo, tree, other, env.home]) {
      assert.deepEqual(
        ids((await env.cli(['runs', 'list', '--all'], 0, cwd)).stdout),
        all,
      );
      for (const [target, expected] of [
        [env.repo, current],
        [tree, current],
        [other, ['project-two']],
      ] as const) {
        assert.deepEqual(
          ids(
            (await env.cli(['runs', 'list', '--cwd', target], 0, cwd)).stdout,
          ),
          expected,
        );
      }
      for (const command of ['show', 'logs']) {
        assert.match(
          (await env.cli(['runs', command, 'project-one'], 0, cwd)).stdout,
          /project-one/,
        );
      }
    }
  },
);

scenario(
  '无效查询范围拒绝且不初始化仓库，all 不依赖当前项目有效性',
  async (env) => {
    await env.cli([
      'run',
      'global:quality',
      '可查询历史',
      '--run-id',
      'query-history',
    ]);
    await env.cli(['runs', 'list', '--all', '--cwd', env.repo], 2);
    await env.cli(['runs', 'list', '--cwd', env.home], 2);
    await env.cli(['runs', 'list', '--cwd', join(env.state, 'missing')], 2);
    const uninitialized = join(env.state, 'uninitialized');
    await mkdir(uninitialized);
    assert.equal(
      (await env.command('git', ['init', '-b', 'main'], uninitialized)).code,
      0,
    );
    const moved = join(env.state, 'moved');
    await rename(env.repo, moved);
    for (const cwd of [uninitialized, moved]) {
      await env.cli(['runs', 'list'], 2, cwd);
      await env.cli(['runs', 'list', '--cwd', cwd], 2, env.home);
      assert.deepEqual(
        ids((await env.cli(['runs', 'list', '--all'], 0, cwd)).stdout),
        ['query-history'],
      );
      await env.cli(['runs', 'list'], 2, cwd);
      for (const command of ['show', 'logs']) {
        assert.match(
          (await env.cli(['runs', command, 'query-history'], 0, cwd)).stdout,
          /query-history/,
        );
        assert.match(
          (await env.cli(['runs', command, 'missing-run'], 2, cwd)).stderr,
          /未找到运行/,
        );
      }
    }
  },
);

scenario(
  '结束后缺失日志返回 1 并继续读取其余文件，不改写成功事实',
  async (env) => {
    await env.cli([
      'run',
      'global:quality',
      '日志缺失',
      '--run-id',
      'missing-log',
    ]);
    const db = openDatabase({
      path: join(env.home, '.sofa/sofa.db'),
      scope: 'global',
    });
    try {
      const before = getRunDetails(db, 'missing-log');
      assert.ok(before);
      const check = before.checks.find(({ check }) => check.name === 'test');
      assert.ok(check);
      await rm(check.check.stdoutPath);
      const result = await env.cli(
        ['runs', 'logs', 'missing-log'],
        1,
        env.home,
      );
      assert.match(result.stderr, /日志不可读取/);
      assert.ok(result.stderr.includes(check.check.stdoutPath));
      assert.match(result.stdout, /checked lint/);
      assert.match(result.stdout, /checked typecheck/);
      assert.match(result.stdout, /checked build/);
      assert.deepEqual(getRunDetails(db, 'missing-log'), before);
      await env.cli(['runs', 'show', 'missing-log'], 0, env.home);
    } finally {
      db.close();
    }
  },
);
