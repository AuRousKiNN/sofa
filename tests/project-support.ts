import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { createProcessScope } from '../src/modules/processes/index.js';
import { createProjects } from '../src/modules/projects/index.js';
import { openDatabase } from '../src/modules/storage/index.js';
import { createWorkspaces } from '../src/modules/workspaces/index.js';

export function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 10000,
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
export function repository(path: string): void {
  mkdirSync(join(path, 'nested'), { recursive: true });
  mkdirSync(join(path, 'specs'));
  git(path, 'init', '-b', 'main');
  git(path, 'config', 'user.name', 'SOFA 测试');
  git(path, 'config', 'user.email', 'test@sofa.invalid');
  git(path, 'config', 'commit.gpgsign', 'false');
  git(path, 'config', 'core.hooksPath', '/dev/null');
  writeFileSync(join(path, 'specs', 'spec.md'), '保留已跟踪规格');
  git(path, 'add', '.');
  git(path, 'commit', '-m', '建立测试项目');
}
export function projectEnvironment(t: TestContext) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'sofa-projects-')));
  const main = join(directory, '中文项目 with spaces');
  repository(main);
  const database = openDatabase({
    scope: 'global',
    path: join(directory, 'global.db'),
    busyTimeoutMs: 5000,
  });
  const scope = createProcessScope({
    database,
    runId: '项目测试',
    graceMs: 30,
  });
  const workspaces = createWorkspaces({ processes: scope });
  const projects = createProjects({ globalDatabase: database, workspaces });
  t.after(async () => {
    const closed = await scope.close({ force: true });
    database.close();
    rmSync(directory, { recursive: true, force: true });
    assert.equal(closed.childrenExited, true);
  });
  return { directory, main, database, scope, workspaces, projects };
}
