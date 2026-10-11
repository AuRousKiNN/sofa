import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { acquireResources } from '../src/modules/coordination/index.js';
import { ProjectError } from '../src/modules/projects/index.js';
import {
  openDatabase,
  projectIdentity,
  projects as projectTable,
} from '../src/modules/storage/index.js';
import { git, projectEnvironment, repository } from './project-support.js';

function reason(reason: ProjectError['reason']) {
  return (error: unknown) => {
    assert.ok(error instanceof ProjectError);
    assert.equal(error.reason, reason);
    return true;
  };
}
await test('显式初始化建立唯一安装，子目录/符号链接/关联树共享身份与配置', async (t) => {
  const env = projectEnvironment(t);
  const linked = join(env.directory, '关联工作树');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  mkdirSync(join(linked, 'nested'));
  const project = await env.projects.initialize(join(linked, 'nested'));
  assert.equal(project.mainWorkspacePath, env.main);
  assert.equal(project.selected.workspacePath, linked);
  assert.equal(existsSync(join(linked, '.sofa')), false);
  assert.ok(existsSync(project.workflowsPath));
  assert.ok(existsSync(project.indexesPath));
  assert.equal(
    git(env.main, 'check-ignore', '.sofa/project.db'),
    '.sofa/project.db',
  );
  assert.equal(
    git(linked, 'check-ignore', '.sofa/project.db'),
    '.sofa/project.db',
  );
  assert.equal(git(env.main, 'ls-files', 'specs'), 'specs/spec.md');
  assert.equal(git(env.main, 'status', '--porcelain'), '');
  await env.projects.withConfiguration(linked, (config) =>
    config.set('project', 'defaults.model', '项目模型'),
  );
  const alias = join(env.directory, 'alias');
  symlinkSync(env.main, alias);
  const same = await env.projects.locate(join(alias, 'nested'));
  assert.equal(same.projectId, project.projectId);
  await env.projects.withConfiguration(env.main, (config) => {
    assert.deepEqual(config.get('defaults.model').sources, {
      'defaults.model': 'project',
    });
    assert.deepEqual(config.get('defaults.model').values, {
      defaults: { model: '项目模型' },
    });
    config.unset('project', 'defaults.model');
    assert.deepEqual(config.get('defaults.model').sources, {
      'defaults.model': 'global',
    });
  });
  assert.equal(env.database.db.select().from(projectTable).all().length, 1);
});
await test('重复初始化保留用户内容、配置、项目源码及 Git 排除内容，仅补齐目录', async (t) => {
  const env = projectEnvironment(t);
  const exclude = join(env.main, '.git/info/exclude');
  writeFileSync(exclude, '# 用户排除\nprivate/\n');
  mkdirSync(join(env.main, '.sofa/workflows'), { recursive: true });
  writeFileSync(
    join(env.main, '.sofa/workflows/custom.ts'),
    'export default async () => 42;',
  );
  writeFileSync(join(env.main, '.sofa/notes.md'), '用户资料');
  const first = await env.projects.initialize(env.main);
  await env.projects.withConfiguration(env.main, (config) =>
    config.set('project', 'codex.fast_mode', true),
  );
  const originalExclude = readFileSync(exclude, 'utf8');
  rmSync(first.indexesPath, { recursive: true });
  await assert.rejects(
    env.projects.locate(env.main),
    reason('installation-invalid'),
  );
  const second = await env.projects.initialize(env.main);
  assert.equal(second.projectId, first.projectId);
  assert.equal(readFileSync(exclude, 'utf8'), originalExclude);
  assert.match(originalExclude, /private\//);
  assert.equal(
    readFileSync(join(first.installationPath, 'notes.md'), 'utf8'),
    '用户资料',
  );
  assert.match(
    readFileSync(join(first.workflowsPath, 'custom.ts'), 'utf8'),
    /42/,
  );
  await env.projects.withConfiguration(env.main, (config) =>
    assert.equal(
      config.snapshot({}, { requireQuality: false }).values.codex.fast_mode,
      true,
    ),
  );
});
await test('未初始化/缺失安装/身份不符时普通定位拒绝且不隐式创建', async (t) => {
  const env = projectEnvironment(t);
  await assert.rejects(
    env.projects.locate(env.main),
    reason('not-initialized'),
  );
  assert.equal(existsSync(join(env.main, '.sofa')), false);
  const installed = await env.projects.initialize(env.main);
  rmSync(installed.databasePath);
  await assert.rejects(
    env.projects.locate(env.main),
    reason('installation-invalid'),
  );
  assert.equal(existsSync(installed.databasePath), false);
  await assert.rejects(
    env.projects.relink(env.main),
    reason('not-initialized'),
  );
  const recovered = await env.projects.initialize(env.main);
  assert.equal(recovered.projectId, installed.projectId);
  assert.equal(
    (await env.projects.locate(env.main)).projectId,
    installed.projectId,
  );
});
await test('独立 clone 即使远程相同也建立新项目身份', async (t) => {
  const env = projectEnvironment(t);
  const original = await env.projects.initialize(env.main);
  const clone = join(env.directory, 'clone');
  git(env.directory, 'clone', env.main, clone);
  const project = await env.projects.initialize(clone);
  assert.notEqual(project.projectId, original.projectId);
  assert.notEqual(project.commonDirectory, original.commonDirectory);
  assert.equal(env.database.db.select().from(projectTable).all().length, 2);
});
await test('登记丢失后从项目库重关联，不改身份与配置', async (t) => {
  const env = projectEnvironment(t);
  const original = await env.projects.initialize(env.main);
  await env.projects.withConfiguration(env.main, (config) =>
    config.set('project', 'defaults.model', '保留模型'),
  );
  env.database.db
    .delete(projectTable)
    .where(eq(projectTable.projectId, original.projectId))
    .run();
  await assert.rejects(
    env.projects.locate(env.main),
    reason('not-initialized'),
  );
  const relinked = await env.projects.relink(env.main);
  assert.equal(relinked.projectId, original.projectId);
  await env.projects.withConfiguration(env.main, (config) =>
    assert.deepEqual(config.get('defaults.model', 'project').values, {
      defaults: { model: '保留模型' },
    }),
  );
});
await test('项目移动显式重关联保留稳定身份，原位置失效不宣告可用', async (t) => {
  const env = projectEnvironment(t);
  const original = await env.projects.initialize(env.main);
  const moved = join(env.directory, 'moved');
  renameSync(env.main, moved);
  await assert.rejects(
    env.projects.initialize(moved),
    reason('identity-choice'),
  );
  await assert.rejects(env.projects.locate(moved), reason('not-initialized'));
  const relinked = await env.projects.relink(moved);
  assert.equal(relinked.projectId, original.projectId);
  assert.equal(relinked.commonDirectory, join(moved, '.git'));
  assert.equal(
    (await env.projects.locate(moved)).projectId,
    original.projectId,
  );
  assert.equal(env.database.db.select().from(projectTable).all().length, 1);
});
await test('完整复制必须明确选择：新身份保留复制配置，原登记不变且重试不重复换 ID', async (t) => {
  const env = projectEnvironment(t);
  const original = await env.projects.initialize(env.main);
  await env.projects.withConfiguration(env.main, (config) =>
    config.set('project', 'defaults.model', '复制模型'),
  );
  const copy = join(env.directory, 'copy');
  cpSync(env.main, copy, { recursive: true });
  await assert.rejects(
    env.projects.initialize(copy),
    reason('identity-choice'),
  );
  await assert.rejects(env.projects.relink(copy), reason('identity-choice'));
  const created = await env.projects.initialize(copy, { newIdentity: true });
  assert.notEqual(created.projectId, original.projectId);
  assert.equal(
    (await env.projects.initialize(copy, { newIdentity: true })).projectId,
    created.projectId,
  );
  assert.equal(
    (await env.projects.locate(env.main)).projectId,
    original.projectId,
  );
  await env.projects.withConfiguration(copy, (config) =>
    assert.deepEqual(config.get('defaults.model', 'project').values, {
      defaults: { model: '复制模型' },
    }),
  );
  assert.equal(env.database.db.select().from(projectTable).all().length, 2);
});
await test('完整复制选择迁移原身份需 --move，保留历史且原位置普通使用被拒绝', async (t) => {
  const env = projectEnvironment(t);
  const original = await env.projects.initialize(env.main);
  env.database.db.run(
    sql`INSERT INTO runs (run_id, project_id, workspace_path, host_process_id, workflow, status, created_at, started_at, ended_at) VALUES ('历史运行', ${original.projectId}, ${env.main}, ${env.scope.host.id}, 'global:quality', 'success', '过去', '过去', '过去')`,
  );
  const copy = join(env.directory, 'copy');
  cpSync(env.main, copy, { recursive: true });
  const migrated = await env.projects.relink(copy, { move: true });
  assert.equal(migrated.projectId, original.projectId);
  assert.equal(
    env.database.db.get<{ project_id: string }>(
      sql`SELECT project_id FROM runs WHERE run_id = '历史运行'`,
    )?.project_id,
    original.projectId,
  );
  await assert.rejects(
    env.projects.locate(env.main),
    reason('not-initialized'),
  );
  await assert.rejects(
    env.projects.initialize(env.main),
    reason('identity-choice'),
  );
  assert.equal((await env.projects.locate(copy)).projectId, original.projectId);
});
await test('即使全局登记丢失，复制的本地绑定仍要求明确身份选择', async (t) => {
  const env = projectEnvironment(t);
  const original = await env.projects.initialize(env.main);
  const copy = join(env.directory, 'copy');
  cpSync(env.main, copy, { recursive: true });
  env.database.db.delete(projectTable).run();
  await assert.rejects(
    env.projects.initialize(copy),
    reason('identity-choice'),
  );
  const changed = await env.projects.initialize(copy, { newIdentity: true });
  assert.notEqual(changed.projectId, original.projectId);
});
await test('仓库/安装位置登记冲突不改已有身份和全局登记', async (t) => {
  const env = projectEnvironment(t);
  const original = await env.projects.initialize(env.main);
  const database = openDatabase({
    scope: 'project',
    path: original.databasePath,
  });
  database.db.update(projectIdentity).set({ projectId: '冲突身份' }).run();
  database.close();
  await assert.rejects(
    env.projects.initialize(env.main),
    reason('registration-conflict'),
  );
  await assert.rejects(
    env.projects.locate(env.main),
    reason('installation-invalid'),
  );
  assert.equal(
    env.database.db.select().from(projectTable).get()?.projectId,
    original.projectId,
  );
});
await test('项目仍有资源占用时不迁移、不更换身份或清理占用', async (t) => {
  const env = projectEnvironment(t);
  const original = await env.projects.initialize(env.main);
  const acquired = acquireResources(env.database, {
    host: env.scope.host,
    resources: [
      {
        resource: { kind: 'installation', projectId: original.projectId },
        access: 'read',
      },
    ],
  });
  assert.equal(acquired.status, 'acquired');
  const copy = join(env.directory, 'copy');
  cpSync(env.main, copy, { recursive: true });
  await assert.rejects(
    env.projects.relink(copy, { move: true }),
    reason('active-resources'),
  );
  await assert.rejects(
    env.projects.initialize(copy, { newIdentity: true }),
    reason('active-resources'),
  );
  assert.equal(
    env.database.db.select().from(projectTable).get()?.mainWorkspacePath,
    env.main,
  );
});
for (const [name, target] of [
  ['安装目录', '.sofa'],
  ['工作流目录', '.sofa/workflows'],
  ['索引目录', '.sofa/indexes'],
  ['未知配置', '.sofa/config.json'],
] as const) {
  await test(`同名用户文件保护：${name}，拒绝前不保存身份或登记`, async (t) => {
    const env = projectEnvironment(t);
    const path = join(env.main, target);
    if (target !== '.sofa') mkdirSync(join(env.main, '.sofa'));
    writeFileSync(path, '用户内容');
    await assert.rejects(
      env.projects.initialize(env.main),
      reason('file-conflict'),
    );
    assert.equal(readFileSync(path, 'utf8'), '用户内容');
    assert.equal(existsSync(join(env.main, '.sofa/project.db')), false);
    assert.equal(env.database.db.select().from(projectTable).all().length, 0);
  });
}
await test('已有同名空库、非 SQLite 和未知 schema 不被初始化覆盖', async (t) => {
  const env = projectEnvironment(t);
  mkdirSync(join(env.main, '.sofa'));
  const path = join(env.main, '.sofa/project.db');
  for (const contents of ['', '用户数据库内容']) {
    writeFileSync(path, contents);
    await assert.rejects(env.projects.initialize(env.main));
    assert.equal(readFileSync(path, 'utf8'), contents);
    assert.equal(env.database.db.select().from(projectTable).all().length, 0);
  }
});
await test('符号链接安装和排除文件受到保护，不改外部内容', async (t) => {
  const env = projectEnvironment(t);
  const target = join(env.directory, 'outside');
  mkdirSync(target);
  symlinkSync(target, join(env.main, '.sofa'));
  await assert.rejects(
    env.projects.initialize(env.main),
    reason('file-conflict'),
  );
  assert.equal(existsSync(join(target, 'project.db')), false);
  rmSync(join(env.main, '.sofa'));
  mkdirSync(join(env.main, '.sofa'));
  symlinkSync(target, join(env.main, '.sofa/workflows'));
  await assert.rejects(env.projects.initialize(env.main), (error) => {
    assert.ok(error instanceof ProjectError);
    assert.equal(error.reason, 'file-conflict');
    assert.ok(error.paths.includes(join(env.main, '.sofa/workflows')));
    return true;
  });
  assert.equal(existsSync(join(env.main, '.sofa/project.db')), false);
  rmSync(join(env.main, '.sofa'), { recursive: true });
  const outside = join(target, 'exclude');
  writeFileSync(outside, '用户排除');
  rmSync(join(env.main, '.git/info/exclude'));
  symlinkSync(outside, join(env.main, '.git/info/exclude'));
  await assert.rejects(
    env.projects.initialize(env.main),
    reason('file-conflict'),
  );
  assert.equal(readFileSync(outside, 'utf8'), '用户排除');
});
await test('共享安装 Git 跟踪冲突逐项报告，已跟踪 specs 不受影响', async (t) => {
  const env = projectEnvironment(t);
  mkdirSync(join(env.main, '.sofa'));
  const path = join(env.main, '.sofa/user.txt');
  writeFileSync(path, '已跟踪用户内容');
  git(env.main, 'add', '.sofa/user.txt');
  await assert.rejects(env.projects.initialize(env.main), (error) => {
    assert.ok(error instanceof ProjectError);
    assert.equal(error.reason, 'file-conflict');
    assert.ok(error.paths.includes(path));
    return true;
  });
  assert.equal(git(env.main, 'ls-files', '.sofa'), '.sofa/user.txt');
  assert.equal(git(env.main, 'ls-files', 'specs'), 'specs/spec.md');
  assert.equal(existsSync(join(env.main, '.sofa/project.db')), false);
});
await test('用户否定 Git 排除规则时停止登记，处理规则后重试复用已保存身份', async (t) => {
  const env = projectEnvironment(t);
  writeFileSync(join(env.main, '.gitignore'), '!.sofa/\n!.sofa/**\n');
  await assert.rejects(
    env.projects.initialize(env.main),
    reason('file-conflict'),
  );
  const database = openDatabase({
    scope: 'project',
    path: join(env.main, '.sofa/project.db'),
  });
  const first = database.db.select().from(projectIdentity).get()?.projectId;
  database.close();
  assert.ok(first);
  assert.equal(env.database.db.select().from(projectTable).all().length, 0);
  writeFileSync(join(env.main, '.gitignore'), '# 已处理\n');
  assert.equal((await env.projects.initialize(env.main)).projectId, first);
});
await test('全局安装位置已占用时新仓库不能覆盖登记', async (t) => {
  const env = projectEnvironment(t);
  const other = join(env.directory, 'other');
  repository(other);
  env.database.db
    .insert(projectTable)
    .values({
      projectId: '别的项目',
      mainWorkspacePath: env.main,
      commonDirectory: join(other, '.git'),
    })
    .run();
  await assert.rejects(
    env.projects.initialize(env.main),
    reason('registration-conflict'),
  );
  assert.equal(
    env.database.db.select().from(projectTable).get()?.projectId,
    '别的项目',
  );
});
