import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  openDatabase,
  projectIdentity,
  projects as projectTable,
} from '../storage/index.js';
import type { Workspaces } from '../workspaces/index.js';
import { createProjects, ProjectError } from './index.js';
import { createProjectsImplementation } from './projects.js';

// 只固定工作区识别；项目的文件、SQLite 和登记事务由生产代码执行。
function projectWorkspaces(
  main: string,
): Pick<Workspaces, 'inspect' | 'inspectProject'> {
  const selected = {
    workspacePath: main,
    commonDirectory: realpathSync(join(main, '.git')),
  };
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
        excludePath: join(main, '.git/info/exclude'),
        trackedInstallationPaths: [],
        installationIgnored:
          ignored.stdout.split('\n').filter(Boolean).length === 3,
      });
    },
  };
}

await test('预检后仓库被另一身份登记，登记事务拒绝覆盖；冲突移除后重试复用本地身份', async (t) => {
  const directory = realpathSync(
    mkdtempSync(join(tmpdir(), 'sofa-project-race-')),
  );
  const main = join(directory, 'project');
  mkdirSync(main);
  const initialized = spawnSync('git', ['init', '-b', 'main'], {
    cwd: main,
    encoding: 'utf8',
  });
  assert.equal(initialized.status, 0, initialized.stderr);
  const database = openDatabase({
    scope: 'global',
    path: join(directory, 'global.db'),
  });
  t.after(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const workspaces = projectWorkspaces(main);
  let identity: string | undefined;
  // 将竞争写入固定在初步检查之后、最终登记事务之前。
  const interrupted = createProjectsImplementation(
    { globalDatabase: database, workspaces },
    (step) => {
      if (step !== 'exclusion-ready') return;
      const local = openDatabase({
        scope: 'project',
        path: join(main, '.sofa/project.db'),
      });
      try {
        identity = local.db.select().from(projectIdentity).get()?.projectId;
      } finally {
        local.close();
      }
      assert.ok(identity);
      database.db
        .insert(projectTable)
        .values({
          projectId: '竞争登记',
          mainWorkspacePath: main,
          commonDirectory: join(main, '.git'),
        })
        .run();
    },
  );
  await assert.rejects(interrupted.initialize(main), (error: unknown) => {
    assert.ok(error instanceof ProjectError);
    assert.equal(error.reason, 'registration-conflict');
    return true;
  });
  assert.equal(
    database.db.select().from(projectTable).get()?.projectId,
    '竞争登记',
  );
  const local = openDatabase({
    scope: 'project',
    path: join(main, '.sofa/project.db'),
  });
  try {
    assert.equal(
      local.db.select().from(projectIdentity).get()?.projectId,
      identity,
    );
  } finally {
    local.close();
  }

  // 模拟用户明确处理冲突，再从保留的安装继续；不自动清理其他登记。
  database.db.delete(projectTable).run();
  const projects = createProjects({ globalDatabase: database, workspaces });
  const retried = await projects.initialize(main);
  assert.equal(retried.projectId, identity);
  assert.equal((await projects.locate(main)).projectId, identity);
  assert.equal(database.db.select().from(projectTable).all().length, 1);
});
