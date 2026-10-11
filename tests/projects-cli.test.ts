import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  openDatabase,
  projectIdentity,
  projects as projectTable,
} from '../src/modules/storage/index.js';
import { git, repository } from './project-support.js';

const cliPath = fileURLToPath(new URL('../dist/main.js', import.meta.url));
function environment(t: TestContext) {
  const directory = realpathSync(
    mkdtempSync(join(tmpdir(), 'sofa-project-cli-')),
  );
  const main = join(directory, 'project');
  repository(main);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const env = {
    ...process.env,
    HOME: directory,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  return {
    directory,
    main,
    env,
    cli(args: readonly string[], cwd = directory) {
      const result = spawnSync(process.execPath, [cliPath, ...args], {
        cwd,
        env,
        encoding: 'utf8',
        timeout: 20000,
      });
      assert.equal(result.error, undefined);
      assert.equal(result.signal, null);
      return result;
    },
  };
}
function id(main: string) {
  const database = openDatabase({
    scope: 'project',
    path: join(main, '.sofa/project.db'),
  });
  try {
    const identity = database.db.select().from(projectIdentity).get();
    assert.ok(identity);
    return identity.projectId;
  } finally {
    database.close();
  }
}
await test('project init 与 --project 配置 CLI 从当前/指定/关联树使用唯一安装', (t) => {
  const env = environment(t);
  const initialized = env.cli(['project', 'init', '--cwd', 'project/nested']);
  assert.equal(initialized.status, 0, initialized.stderr);
  assert.match(initialized.stdout, /项目已初始化/);
  const linked = join(env.directory, 'linked');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  assert.equal(
    env.cli([
      'config',
      'set',
      'defaults.model',
      '"项目模型"',
      '--project',
      '--cwd',
      'linked',
    ]).status,
    0,
  );
  const query = env.cli(['config', 'get', 'defaults.model'], env.main);
  assert.equal(query.status, 0, query.stderr);
  const actual: unknown = JSON.parse(query.stdout);
  assert.deepEqual(actual, {
    values: { defaults: { model: '项目模型' } },
    sources: { 'defaults.model': 'project' },
  });
  const explicit = env.cli([
    'config',
    'get',
    'codex',
    '--project',
    '--cwd',
    linked,
  ]);
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.deepEqual(JSON.parse(explicit.stdout), { values: {}, sources: {} });
  const inherited = env.cli([
    'config',
    'get',
    'codex.fast_mode',
    '--effective',
    '--cwd',
    'linked',
  ]);
  assert.equal(inherited.status, 0, inherited.stderr);
  assert.match(inherited.stdout, /global/);
  assert.equal(
    env.cli(['config', 'unset', 'defaults.model', '--project'], linked).status,
    0,
  );
  assert.match(
    env.cli(['config', 'get', 'defaults.model'], linked).stdout,
    /gpt-6-sol/,
  );
  assert.equal(existsSync(join(linked, '.sofa')), false);
  assert.equal(git(env.main, 'status', '--porcelain'), '');
});
await test('项目 CLI 默认查询拒绝未初始化仓库，不隐式安装，显式全局仍可用', (t) => {
  const env = environment(t);
  for (const args of [
    ['config', 'list'],
    ['config', 'list', '--project'],
    ['config', 'list', '--effective'],
    ['config', 'set', 'codex.fast_mode', 'true', '--project'],
  ]) {
    const result = env.cli(args, env.main);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /not-initialized/);
    assert.equal(result.stdout, '');
  }
  assert.equal(existsSync(join(env.main, '.sofa')), false);
  assert.equal(env.cli(['config', 'list', '--global'], env.main).status, 0);
  assert.equal(env.cli(['config', 'list']).status, 0);
});
await test('项目 CLI 解析拒绝互斥来源、无层修改、无效 JSON、未知项及多余参数', (t) => {
  const env = environment(t);
  for (const args of [
    ['config', 'list', '--global', '--project'],
    ['config', 'get', 'codex', '--project', '--effective'],
    ['config', 'list', '--global', '--cwd', 'project'],
    ['config', 'set', 'codex.fast_mode', 'true'],
    ['config', 'set', 'defaults.model', 'bad-json', '--project'],
    ['config', 'unset', 'defaults.model'],
    ['project', 'init', '--move'],
    ['project', 'relink', '--new-identity'],
    ['project', 'init', 'extra'],
  ]) {
    const result = env.cli(args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
    assert.equal(result.stdout, '');
  }
  for (const args of [
    ['project', '--help'],
    ['project', 'init', '--help'],
    ['project', 'relink', '--help'],
    ['config', 'list', '--help'],
  ])
    assert.equal(env.cli(args).status, 0);
  assert.equal(existsSync(join(env.directory, '.sofa')), false);
});
await test('项目配置 CLI 不能扩大本机授权，unset 保持继承', (t) => {
  const env = environment(t);
  assert.equal(env.cli(['project', 'init', '--cwd', 'project']).status, 0);
  assert.equal(
    env.cli(['config', 'set', 'defaults.writes', '["src/"]', '--global'])
      .status,
    0,
  );
  const denied = env.cli([
    'config',
    'set',
    'defaults.writes',
    'null',
    '--project',
    '--cwd',
    'project',
  ]);
  assert.equal(denied.status, 2);
  assert.match(denied.stderr, /不能扩大/);
  assert.equal(
    env.cli(
      ['config', 'set', 'defaults.writes', '["src/foo.ts"]', '--project'],
      env.main,
    ).status,
    0,
  );
  assert.equal(
    env.cli(['config', 'unset', 'defaults.writes', '--project'], env.main)
      .status,
    0,
  );
  assert.match(
    env.cli(['config', 'get', 'defaults.writes'], env.main).stdout,
    /global/,
  );
});
await test('project relink CLI 处理移动，复制明确迁移或新项目', (t) => {
  const env = environment(t);
  assert.equal(env.cli(['project', 'init'], env.main).status, 0);
  const original = id(env.main);
  const moved = join(env.directory, 'moved');
  renameSync(env.main, moved);
  assert.equal(env.cli(['project', 'init', '--cwd', moved]).status, 2);
  const relink = env.cli(['project', 'relink', '--cwd', moved]);
  assert.equal(relink.status, 0, relink.stderr);
  assert.equal(id(moved), original);
  const copy = join(env.directory, 'copy');
  cpSync(moved, copy, { recursive: true });
  const refused = env.cli(['project', 'relink', '--cwd', copy]);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /--move/);
  const fresh = env.cli(['project', 'init', '--cwd', copy, '--new-identity']);
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.notEqual(id(copy), original);
  assert.equal(id(moved), original);
});
await test('四个真实 CLI 进程从主/关联工作树并发初始化得到同一身份与登记', async (t) => {
  const env = environment(t);
  const linked = join(env.directory, 'linked');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  const results = await Promise.all(
    Array.from(
      { length: 4 },
      (_, i) =>
        new Promise<{ code: number | null; output: string; errors: string }>(
          (resolve, reject) => {
            const child = spawn(
              process.execPath,
              [cliPath, 'project', 'init'],
              {
                cwd: i % 2 ? linked : env.main,
                env: env.env,
                stdio: ['ignore', 'pipe', 'pipe'],
              },
            );
            let output = '',
              errors = '';
            child.stdout.on('data', (data: Buffer) => {
              output += data.toString();
            });
            child.stderr.on('data', (data: Buffer) => {
              errors += data.toString();
            });
            child.on('error', reject);
            child.on('close', (code) => resolve({ code, output, errors }));
          },
        ),
    ),
  );
  const identity = id(env.main);
  for (const result of results) {
    assert.equal(result.code, 0, result.errors);
    assert.ok(result.output.includes(identity));
  }
  const database = openDatabase({
    scope: 'global',
    path: join(env.directory, '.sofa/sofa.db'),
  });
  try {
    const records = database.db.select().from(projectTable).all();
    assert.equal(records.length, 1);
    assert.equal(records[0]?.projectId, identity);
  } finally {
    database.close();
  }
  assert.equal(existsSync(join(linked, '.sofa')), false);
  assert.equal(env.cli(['config', 'list', '--project'], linked).status, 0);
  assert.equal(
    readFileSync(join(env.main, 'specs/spec.md'), 'utf8'),
    '保留已跟踪规格',
  );
});
await test('全局登记成功后丢失必要目录，普通项目 CLI 拒绝直到显式 init 补齐', (t) => {
  const env = environment(t);
  assert.equal(env.cli(['project', 'init'], env.main).status, 0);
  const identity = id(env.main);
  rmSync(join(env.main, '.sofa/workflows'), { recursive: true });
  assert.equal(env.cli(['config', 'list', '--project'], env.main).status, 2);
  assert.equal(existsSync(join(env.main, '.sofa/workflows')), false);
  assert.equal(env.cli(['project', 'init'], env.main).status, 0);
  assert.equal(id(env.main), identity);
  assert.equal(env.cli(['config', 'list', '--project'], env.main).status, 0);
});
