import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cliPath = fileURLToPath(new URL('../dist/main.js', import.meta.url));
function cli(directory: string, args: readonly string[]) {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: directory,
    env: { ...process.env, HOME: directory },
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  return result;
}
await test('项目外全局配置 CLI 读写、JSON 复合值、来源与 unset 不恢复初始值', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-config-cli-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const list = cli(directory, ['config', 'list', '--global']);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /gpt-6-astra/);
  assert.equal(existsSync(join(directory, '.sofa', 'sofa.db')), true);
  for (const args of [
    ['config', 'set', 'codex.fast_mode', 'true', '--global'],
    ['config', 'set', 'defaults.model', '"custom-model"', '--global'],
    [
      'config',
      'set',
      'workspace.prepare',
      '[["pnpm","install"],["pnpm","build"]]',
      '--global',
    ],
    ['config', 'set', 'codex', '{"turn_timeout_s":900}', '--global'],
  ]) {
    const result = cli(directory, args);
    assert.equal(result.status, 0, result.stderr);
  }
  const get = cli(directory, ['config', 'get', 'codex', '--effective']);
  assert.equal(get.status, 0, get.stderr);
  const result: unknown = JSON.parse(get.stdout);
  assert.deepEqual(result, {
    values: {
      codex: {
        fast_mode: true,
        auth: 'cli',
        approval_mode: 'auto_review',
        turn_timeout_s: 900,
        startup_timeout_s: 30,
        shutdown_grace_s: 10,
        command_network_access: false,
      },
    },
    sources: {
      'codex.fast_mode': 'global',
      'codex.auth': 'global',
      'codex.approval_mode': 'global',
      'codex.turn_timeout_s': 'global',
      'codex.startup_timeout_s': 'global',
      'codex.shutdown_grace_s': 'global',
      'codex.command_network_access': 'global',
    },
  });
  assert.equal(
    cli(directory, ['config', 'unset', 'defaults.model', '--global']).status,
    0,
  );
  assert.equal(
    cli(directory, [
      'config',
      'get',
      'defaults.model',
      '--global',
    ]).stdout.trim(),
    '{\n  "values": {},\n  "sources": {}\n}',
  );
  assert.equal(cli(directory, ['config', 'list']).status, 0);
});
await test('配置 CLI 拒绝无层修改、未知键、无效 JSON、越界值和多余参数', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-config-cli-invalid-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const args of [
    ['config', 'set', 'codex.fast_mode', 'true'],
    ['config', 'unset', 'defaults.model'],
    ['config', 'set', 'defaults.model', 'plain-string', '--global'],
    ['config', 'get', 'codex', '--global', '--effective'],
    ['config', 'get', 'codex', '--project'],
    ['config', 'set', 'typo', 'true', '--global'],
    ['config', 'set', 'codex.fast_mode', 'null', '--global'],
    ['config', 'set', 'defaults.model', '""', '--global'],
    [
      'config',
      'set',
      'agents.planner.subagents.max_concurrent',
      '7',
      '--global',
    ],
    ['config', 'set', 'codex.fast_mode', 'true', '--global', 'extra'],
  ]) {
    const result = cli(directory, args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim());
  }
  assert.equal(
    cli(directory, ['config', 'get', 'codex.fast_mode', '--global']).status,
    0,
  );
});
await test('帮助与解析阶段拒绝不打开数据库', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-config-help-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const args of [[], ['config', '--help'], ['config', 'get', '--help']])
    assert.equal(cli(directory, args).status, 0);
  for (const args of [
    ['config', 'set', 'codex.fast_mode', 'true'],
    ['config', 'unset', 'defaults.model'],
    ['config', 'set', 'defaults.model', 'bad-json', '--global'],
  ])
    assert.equal(cli(directory, args).status, 2);
  assert.equal(existsSync(join(directory, '.sofa')), false);
});
