import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cliPath = fileURLToPath(new URL('../dist/main.js', import.meta.url));

function invokeCli(args: readonly string[]) {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: tmpdir(),
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  return result;
}

for (const args of [[], ['--help'], ['-h']]) {
  await test(`CLI ${args.join(' ') || '无参数'} 显示帮助并成功退出`, () => {
    const result = invokeCli(args);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage: sofa/);
    assert.match(result.stdout, /SOFA/);
    assert.match(result.stdout, /--help/);
    assert.equal(result.stderr, '');
  });
}

for (const args of [['--unknown'], ['unexpected'], ['run', 'global:quality']]) {
  await test(`CLI 拒绝尚不支持的参数：${args.join(' ')}`, () => {
    const result = invokeCli(args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /error:/);
  });
}
