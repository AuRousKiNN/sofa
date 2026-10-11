import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { git, repository } from './project-support.js';

const cliPath = fileURLToPath(new URL('../dist/main.js', import.meta.url));
function environment(t: TestContext) {
  const directory = realpathSync(
    mkdtempSync(join(tmpdir(), 'sofa-workflow-cli-')),
  );
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const main = join(directory, 'project');
  repository(main);
  const env = {
    ...process.env,
    HOME: directory,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  function cli(args: readonly string[], cwd = directory) {
    const result = spawnSync(process.execPath, [cliPath, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 20000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    return result;
  }
  return { directory, main, cli };
}
await test('workflow list 在项目外列出全局源码，空目录友好呈现，列表不执行入口', (t) => {
  const env = environment(t);
  const empty = env.cli(['workflow', 'list']);
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /未发现工作流/);
  assert.equal(existsSync(join(env.directory, '.sofa/workflow')), false);
  mkdirSync(join(env.directory, '.sofa/workflow'));
  writeFileSync(
    join(env.directory, '.sofa/workflow/build.ts'),
    'throw new Error("列表不加载源码")',
  );
  const result = env.cli(['workflow', 'list']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /global:build/);
  assert.ok(
    result.stdout.includes(join(env.directory, '.sofa/workflow/build.ts')),
  );
  assert.doesNotMatch(result.stdout, /project:build/);
});
await test('workflow list 从 --cwd 及关联树列出共享源码，同名来源各占一项', (t) => {
  const env = environment(t);
  const initialized = env.cli(['project', 'init'], env.main);
  assert.equal(initialized.status, 0, initialized.stderr);
  mkdirSync(join(env.directory, '.sofa/workflow'));
  writeFileSync(join(env.directory, '.sofa/workflow/build.ts'), '');
  writeFileSync(join(env.main, '.sofa/workflows/build.ts'), '');
  const linked = join(env.directory, 'linked');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  mkdirSync(join(linked, '.sofa/workflows'), { recursive: true });
  writeFileSync(join(linked, '.sofa/workflows/wrong.ts'), '');
  for (const [args, cwd] of [
    [['workflow', 'list', '--cwd', 'linked'], env.directory],
    [['workflow', 'list'], linked],
    [['workflow', 'list', '--cwd', 'project/nested'], env.directory],
  ] as const) {
    const result = env.cli(args, cwd);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      result.stdout.split('\n').filter((line) => line.includes(':build'))
        .length,
      2,
    );
    assert.match(result.stdout, /global:build/);
    assert.match(result.stdout, /project:build/);
    assert.ok(
      result.stdout.includes(join(env.main, '.sofa/workflows/build.ts')),
    );
    assert.doesNotMatch(result.stdout, /wrong/);
  }
});
await test('workflow list 拒绝未初始化或失效安装、无效参数与源码目录异常', (t) => {
  const env = environment(t);
  for (const [args, cwd] of [
    [['workflow', 'list'], env.main],
    [['workflow', 'list', '--cwd', 'project'], env.directory],
    [['workflow', 'list', '--cwd', '.'], env.directory],
    [['workflow', 'list', '--unknown'], env.directory],
    [['workflow', 'list', 'extra'], env.directory],
  ] as const) {
    const result = env.cli(args, cwd);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, '');
  }
  assert.equal(existsSync(join(env.main, '.sofa')), false);
  assert.equal(env.cli(['workflow', 'list', '--help']).status, 0);
  assert.equal(env.cli(['project', 'init'], env.main).status, 0);
  rmSync(join(env.main, '.sofa/workflows'), { recursive: true });
  assert.equal(env.cli(['workflow', 'list'], env.main).status, 2);
  assert.equal(existsSync(join(env.main, '.sofa/workflows')), false);
  writeFileSync(join(env.directory, '.sofa/workflow'), '不是目录');
  const invalid = env.cli(['workflow', 'list']);
  assert.equal(invalid.status, 2, invalid.stderr);
  assert.match(invalid.stderr, /discovery/);
});
