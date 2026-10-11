import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sql } from 'drizzle-orm';
import {
  openDatabase,
  projectIdentity,
  projects as projectTable,
} from '../storage/index.js';
import type { Workspaces } from '../workspaces/index.js';
import { createProjects } from './index.js';
import { createProjectsImplementation } from './projects.js';
import type { InstallationStep } from './projects.js';

// 安装中断测试只替换工作区能力的组装；Git、数据库、文件仍为真实临时环境。
// 完整受管工作区协作由 tests/projects.test.ts 和 CLI 多进程测试覆盖。
function projectWorkspaces(
  main: string,
): Pick<Workspaces, 'inspect' | 'inspectProject'> {
  const commonDirectory = realpathSync(join(main, '.git'));
  const selected = { workspacePath: main, commonDirectory };
  return {
    inspect: () => Promise.resolve(selected),
    inspectProject: () => {
      const ignored = spawnSync(
        'git',
        [
          'check-ignore',
          '--no-index',
          '--',
          '.sofa/project.db',
          '.sofa/workflows/.sofa-probe',
          '.sofa/indexes/.sofa-probe',
        ],
        { cwd: main, encoding: 'utf8' },
      );
      assert.ok(ignored.status === 0 || ignored.status === 1, ignored.stderr);
      return Promise.resolve({
        ...selected,
        mainWorkspacePath: main,
        excludePath: join(commonDirectory, 'info/exclude'),
        trackedInstallationPaths: [],
        installationIgnored:
          ignored.stdout.split('\n').filter(Boolean).length === 3,
      });
    },
  };
}

for (const step of [
  'identity-saved',
  'directories-ready',
  'configuration-validated',
  'exclusion-ready',
  'registered',
] satisfies InstallationStep[]) {
  await test(`初始化在 ${step} 中断，重试保持身份、配置及用户源码`, async (t) => {
    const directory = realpathSync(
      mkdtempSync(join(tmpdir(), 'sofa-project-interruption-')),
    );
    const main = join(directory, 'project');
    mkdirSync(main);
    const git = spawnSync('git', ['init', '-b', 'main'], {
      cwd: main,
      encoding: 'utf8',
    });
    assert.equal(git.status, 0, git.stderr);
    const database = openDatabase({
      scope: 'global',
      path: join(directory, 'global.db'),
    });
    const workspaces = projectWorkspaces(main);
    t.after(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const failure = new Error(`中断：${step}`);
    const interrupted = createProjectsImplementation(
      { globalDatabase: database, workspaces },
      (current) => {
        if (current === step) throw failure;
      },
    );
    await assert.rejects(
      interrupted.initialize(main),
      (error) => error === failure,
    );
    const path = join(main, '.sofa/project.db');
    const projectDatabase = openDatabase({ scope: 'project', path });
    const identity = projectDatabase.db
      .select()
      .from(projectIdentity)
      .get()?.projectId;
    assert.ok(identity);
    projectDatabase.db.run(
      sql`INSERT INTO configuration (key, value) VALUES ('defaults.model', '"保留配置"')`,
    );
    projectDatabase.close();
    const projects = createProjects({ globalDatabase: database, workspaces });
    if (step === 'registered')
      assert.equal((await projects.locate(main)).projectId, identity);
    else {
      assert.equal(database.db.select().from(projectTable).all().length, 0);
      await assert.rejects(projects.locate(main));
    }
    mkdirSync(join(main, '.sofa/workflows'), { recursive: true });
    writeFileSync(join(main, '.sofa/workflows/custom.ts'), '用户工作流');
    const retried = await projects.initialize(main);
    assert.equal(retried.projectId, identity);
    assert.equal(
      readFileSync(join(retried.workflowsPath, 'custom.ts'), 'utf8'),
      '用户工作流',
    );
    await projects.withConfiguration(main, (configuration) =>
      assert.deepEqual(configuration.get('defaults.model', 'project').values, {
        defaults: { model: '保留配置' },
      }),
    );
    assert.equal((await projects.initialize(main)).projectId, identity);
    assert.ok(existsSync(retried.indexesPath));
  });
}
await test('全局登记事务写入失败不宣告成功，重试复用项目库身份', async (t) => {
  const directory = realpathSync(
    mkdtempSync(join(tmpdir(), 'sofa-project-register-')),
  );
  const main = join(directory, 'project');
  mkdirSync(main);
  assert.equal(
    spawnSync('git', ['init', '-b', 'main'], { cwd: main }).status,
    0,
  );
  const database = openDatabase({
    scope: 'global',
    path: join(directory, 'global.db'),
  });

  t.after(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const projects = createProjects({
    globalDatabase: database,
    workspaces: projectWorkspaces(main),
  });
  database.db.run(
    sql`CREATE TRIGGER fail_registration BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, '登记故障'); END`,
  );
  await assert.rejects(projects.initialize(main), (error) => {
    assert.ok(error instanceof Error && error.cause instanceof Error);
    assert.match(error.cause.message, /登记故障/);
    return true;
  });
  const local = openDatabase({
    scope: 'project',
    path: join(main, '.sofa/project.db'),
  });
  const id = local.db.select().from(projectIdentity).get()?.projectId;
  local.close();
  assert.equal(database.db.select().from(projectTable).all().length, 0);
  database.db.run(sql`DROP TRIGGER fail_registration`);
  assert.equal((await projects.initialize(main)).projectId, id);
});

for (const mode of ['new', 'move'] as const) {
  await test(`复制目录选择 ${mode} 在身份保存后中断，重试复用所选身份且保留原登记`, async (t) => {
    const directory = realpathSync(
      mkdtempSync(join(tmpdir(), 'sofa-project-copy-interruption-')),
    );
    const original = join(directory, 'original');
    const copy = join(directory, 'copy');
    mkdirSync(original);
    assert.equal(
      spawnSync('git', ['init', '-b', 'main'], { cwd: original }).status,
      0,
    );
    const database = openDatabase({
      scope: 'global',
      path: join(directory, 'global.db'),
    });
    t.after(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const source = await createProjects({
      globalDatabase: database,
      workspaces: projectWorkspaces(original),
    }).initialize(original);
    cpSync(original, copy, { recursive: true });
    const options = {
      globalDatabase: database,
      workspaces: projectWorkspaces(copy),
    };
    const error = new Error('身份保存后中断');
    const interrupted = createProjectsImplementation(options, (step) => {
      if (step === 'identity-saved') throw error;
    });
    await assert.rejects(
      mode === 'new'
        ? interrupted.initialize(copy, { newIdentity: true })
        : interrupted.relink(copy, { move: true }),
      (cause) => cause === error,
    );
    const local = openDatabase({
      scope: 'project',
      path: join(copy, '.sofa/project.db'),
    });
    const identity = local.db.select().from(projectIdentity).get()?.projectId;
    local.close();
    assert.ok(identity);
    if (mode === 'new') assert.notEqual(identity, source.projectId);
    else assert.equal(identity, source.projectId);
    assert.equal(
      database.db.select().from(projectTable).get()?.mainWorkspacePath,
      original,
    );
    const retried = createProjects(options);
    const result =
      mode === 'new'
        ? await retried.initialize(copy, { newIdentity: true })
        : await retried.relink(copy, { move: true });
    assert.equal(result.projectId, identity);
    assert.equal((await retried.locate(copy)).projectId, identity);
    assert.equal(
      database.db.select().from(projectTable).all().length,
      mode === 'new' ? 2 : 1,
    );
  });
}
