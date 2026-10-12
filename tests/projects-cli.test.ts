import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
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
import { sql } from 'drizzle-orm';
import {
  acquireResources,
  listResourceOccupancies,
  releaseResources,
} from '../src/modules/coordination/index.js';
import { createProcessScope } from '../src/modules/processes/index.js';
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
  const result = env.cli(['config', 'list'], env.main);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /not-initialized/);
  assert.equal(result.stdout, '');
  assert.equal(existsSync(join(env.main, '.sofa')), false);
  assert.equal(env.cli(['config', 'list', '--global'], env.main).status, 0);
  assert.equal(env.cli(['config', 'list']).status, 0);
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
  assert.deepEqual(
    JSON.parse(env.cli(['config', 'get', 'defaults.writes'], env.main).stdout),
    {
      values: { defaults: { writes: ['src/'] } },
      sources: { 'defaults.writes': 'global' },
    },
  );
  assert.equal(
    env.cli(
      ['config', 'set', 'defaults.writes', '["src/foo.ts"]', '--project'],
      env.main,
    ).status,
    0,
  );
  assert.deepEqual(
    JSON.parse(env.cli(['config', 'get', 'defaults.writes'], env.main).stdout),
    {
      values: { defaults: { writes: ['src/foo.ts'] } },
      sources: { 'defaults.writes': 'project' },
    },
  );
  assert.equal(
    env.cli(['config', 'unset', 'defaults.writes', '--project'], env.main)
      .status,
    0,
  );
  assert.deepEqual(
    JSON.parse(env.cli(['config', 'get', 'defaults.writes'], env.main).stdout),
    {
      values: { defaults: { writes: ['src/'] } },
      sources: { 'defaults.writes': 'global' },
    },
  );
});
await test('项目移动后显式重关联保留身份和配置，随后继续使用', (t) => {
  const env = environment(t);
  assert.equal(env.cli(['project', 'init'], env.main).status, 0);
  assert.equal(
    env.cli(
      ['config', 'set', 'defaults.model', '"保留模型"', '--project'],
      env.main,
    ).status,
    0,
  );
  const original = id(env.main);
  const moved = join(env.directory, 'moved');
  renameSync(env.main, moved);
  assert.equal(env.cli(['project', 'init', '--cwd', moved]).status, 2);
  const relink = env.cli(['project', 'relink', '--cwd', moved]);
  assert.equal(relink.status, 0, relink.stderr);
  assert.equal(id(moved), original);
  assert.match(
    env.cli(['config', 'get', 'defaults.model'], moved).stdout,
    /保留模型/,
  );
});

await test('完整复制选择新项目，保留复制配置，重试不再换 ID，原项目仍可用', (t) => {
  const env = environment(t);
  assert.equal(env.cli(['project', 'init'], env.main).status, 0);
  assert.equal(
    env.cli(
      ['config', 'set', 'defaults.model', '"复制模型"', '--project'],
      env.main,
    ).status,
    0,
  );
  const original = id(env.main);
  const copy = join(env.directory, 'copy');
  cpSync(env.main, copy, { recursive: true });
  const refused = env.cli(['project', 'relink', '--cwd', copy]);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /--move/);
  const created = env.cli(['project', 'init', '--cwd', copy, '--new-identity']);
  assert.equal(created.status, 0, created.stderr);
  const fresh = id(copy);
  assert.notEqual(fresh, original);
  assert.equal(
    env.cli(['project', 'init', '--cwd', copy, '--new-identity']).status,
    0,
  );
  assert.equal(id(copy), fresh);
  assert.match(
    env.cli(['config', 'get', 'defaults.model'], copy).stdout,
    /复制模型/,
  );
  assert.equal(env.cli(['config', 'list'], env.main).status, 0);
  assert.equal(id(env.main), original);
});

await test('完整复制显式迁移须先释放资源；迁移后旧位置拒绝使用，历史仍可查', async (t) => {
  const env = environment(t);
  assert.equal(env.cli(['project', 'init'], env.main).status, 0);
  const original = id(env.main);
  const database = openDatabase({
    scope: 'global',
    path: join(env.directory, '.sofa/sofa.db'),
  });
  try {
    database.db.run(
      sql`INSERT INTO processes (run_id, kind, pid, command, started_at, ended_at) VALUES ('历史移动运行', 'host', 100, '旧宿主', '过去', '过去结束')`,
    );
    database.db.run(
      sql`INSERT INTO runs (run_id, project_id, workspace_path, host_process_id, workflow, status, created_at, started_at, ended_at) VALUES ('历史移动运行', ${original}, ${env.main}, (SELECT max(id) FROM processes), 'global:quality', 'success', '过去', '过去', '过去结束')`,
    );
  } finally {
    database.close();
  }
  const copy = join(env.directory, 'copy');
  cpSync(env.main, copy, { recursive: true });
  const active = openDatabase({
    scope: 'global',
    path: join(env.directory, '.sofa/sofa.db'),
  });
  const holder = createProcessScope({ database: active, runId: '使用安装' });
  try {
    assert.equal(
      acquireResources(active, {
        host: holder.host,
        resources: [
          {
            resource: { kind: 'installation', projectId: original },
            access: 'read',
          },
        ],
      }).status,
      'acquired',
    );
    const before = listResourceOccupancies(active);
    const blocked = env.cli(['project', 'relink', '--cwd', copy, '--move']);
    assert.equal(blocked.status, 2);
    assert.match(blocked.stderr, /active-resources/);
    assert.equal(
      env.cli(['project', 'init', '--cwd', copy, '--new-identity']).status,
      2,
    );
    assert.deepEqual(listResourceOccupancies(active), before);
    assert.equal(id(copy), original);
    const closure = await holder.close();
    assert.equal(
      releaseResources(active, { host: holder.host, closure }).status,
      'released',
    );
  } finally {
    await holder.close({ force: true });
    active.close();
  }
  const migrated = env.cli(['project', 'relink', '--cwd', copy, '--move']);
  assert.equal(migrated.status, 0, migrated.stderr);
  assert.equal(id(copy), original);
  assert.equal(env.cli(['config', 'list'], copy).status, 0);
  assert.equal(env.cli(['config', 'list'], env.main).status, 2);
  const history = env.cli(['runs', 'show', '历史移动运行']);
  assert.equal(history.status, 0, history.stderr);
  assert.match(history.stdout, /历史移动运行/);
  assert.ok(history.stdout.includes(env.main));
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
await test('重复初始化保留配置和用户源码；安装目录丢失时显式修复后继续查询', (t) => {
  const env = environment(t);
  mkdirSync(join(env.main, '.sofa/workflows'), { recursive: true });
  writeFileSync(join(env.main, '.sofa/workflows/custom.ts'), '用户源码');
  writeFileSync(join(env.main, '.sofa/notes.md'), '用户资料');
  const exclude = join(env.main, '.git/info/exclude');
  writeFileSync(exclude, '# 用户规则\nprivate/\n');
  assert.equal(env.cli(['project', 'init'], env.main).status, 0);
  assert.equal(
    env.cli(['config', 'set', 'codex.fast_mode', 'true', '--project'], env.main)
      .status,
    0,
  );
  const identity = id(env.main);
  const originalExclude = readFileSync(exclude, 'utf8');
  rmSync(join(env.main, '.sofa/indexes'), { recursive: true });
  assert.equal(env.cli(['config', 'list', '--project'], env.main).status, 2);
  assert.equal(existsSync(join(env.main, '.sofa/indexes')), false);
  assert.equal(env.cli(['project', 'init'], env.main).status, 0);
  assert.equal(env.cli(['project', 'init'], env.main).status, 0);
  assert.equal(id(env.main), identity);
  assert.equal(readFileSync(exclude, 'utf8'), originalExclude);
  assert.equal(
    readFileSync(join(env.main, '.sofa/workflows/custom.ts'), 'utf8'),
    '用户源码',
  );
  assert.equal(
    readFileSync(join(env.main, '.sofa/notes.md'), 'utf8'),
    '用户资料',
  );
  assert.deepEqual(
    JSON.parse(env.cli(['config', 'get', 'codex.fast_mode'], env.main).stdout),
    {
      values: { codex: { fast_mode: true } },
      sources: { 'codex.fast_mode': 'project' },
    },
  );
});

await test('已有被 Git 跟踪的安装资料不被覆盖，用户解除冲突后可显式安装', (t) => {
  const env = environment(t);
  mkdirSync(join(env.main, '.sofa'));
  const owned = join(env.main, '.sofa/user.txt');
  writeFileSync(owned, '用户内容');
  git(env.main, 'add', '.sofa/user.txt');
  const refused = env.cli(['project', 'init'], env.main);
  assert.equal(refused.status, 2, refused.stderr);
  assert.equal(readFileSync(owned, 'utf8'), '用户内容');
  assert.equal(existsSync(join(env.main, '.sofa/project.db')), false);
  assert.equal(git(env.main, 'ls-files', '.sofa'), '.sofa/user.txt');
  git(env.main, 'rm', '--cached', '.sofa/user.txt');
  const installed = env.cli(['project', 'init'], env.main);
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(readFileSync(owned, 'utf8'), '用户内容');
  assert.equal(git(env.main, 'ls-files', 'specs'), 'specs/spec.md');
  assert.equal(env.cli(['config', 'list'], env.main).status, 0);
});
