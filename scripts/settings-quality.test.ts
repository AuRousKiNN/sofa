import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfiguration } from '../dist/modules/settings/index.js';
import { quality } from '../dist/modules/builtin/index.js';
import type { QualityResult } from '../dist/modules/builtin/index.js';
import type { CommandResult } from '../dist/modules/commands/index.js';

function configuration(t: { after(fn: () => void): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-settings-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return (values: Record<string, unknown>) => {
    writeFileSync(
      join(directory, 'sofa.json'),
      JSON.stringify({
        version: 1,
        quality: [{ name: '检查', command: process.execPath }],
        ...values,
      }),
    );
    return () => loadConfiguration(directory);
  };
}

await test('settings 拒绝 defaults 和角色中的非布尔 fast/subagents', (t) => {
  const configure = configuration(t);
  for (const [field, values] of [
    ['fast', [null, 'true', 1, {}, []]],
    ['subagents', [null, 'false', 0, {}, []]],
  ] as const) {
    for (const value of values) {
      for (const settings of [
        { defaults: { [field]: value }, roles: {} },
        {
          defaults: {},
          roles: {
            [field === 'fast' ? 'builder' : 'scout']: { [field]: value },
          },
        },
      ]) {
        assert.throws(configure(settings), new RegExp(`${field} 必须是布尔值`));
      }
    }
  }
});

await test('settings 拒绝空、非字符串和语法无效的 passWhen', (t) => {
  const configure = configuration(t);
  for (const passWhen of ['', 1, 'result.']) {
    assert.throws(
      configure({
        quality: [{ name: '语法', command: process.execPath, passWhen }],
      }),
      /passWhen/,
    );
  }
});

function exited(exitCode = 0): CommandResult {
  return {
    status: 'exited',
    pid: 1,
    exitCode,
    signal: null,
    error: null,
    cleanupErrors: [],
    outputComplete: true,
    exitObserved: true,
  };
}

await test('quality 按退出码和输出判断，false 后继续整组检查', async () => {
  const partial: QualityResult = { passed: null, checks: [] };
  const calls: number[] = [];
  const result = await quality(
    [
      {
        name: '跳过',
        command: 'check',
        cwd: '.',
        args: [],
        passWhen:
          'JSON.parse(stdout).status !== "failed" && result.exitCode === 7',
      },
      {
        name: '拒绝',
        command: 'check',
        cwd: '.',
        args: [],
        passWhen: '!stderr.includes("failed")',
      },
      { name: '后续', command: 'check', cwd: '.', args: [] },
    ],
    (_command, ordinal) => {
      calls.push(ordinal);
      return Promise.resolve({
        ...exited(ordinal === 0 ? 7 : 0),
        stdout: ordinal === 0 ? JSON.stringify({ status: 'skipped' }) : '',
        stderr: ordinal === 1 ? 'failed' : '',
      });
    },
    partial,
  );
  assert.equal(result, partial);
  assert.deepEqual(calls, [0, 1, 2]);
  assert.equal(result.passed, false);
  assert.deepEqual(
    result.checks.map((check) => check.passed),
    [true, false, true],
  );
});

await test('quality 非布尔、抛错、超时和 Promise 不产生通过结论', async (t) => {
  for (const passWhen of [
    '1',
    'JSON.parse("invalid")',
    '(() => { while (true) {} })()',
    'Promise.resolve(true)',
  ]) {
    await t.test(passWhen, async () => {
      const partial: QualityResult = { passed: null, checks: [] };
      await assert.rejects(
        quality(
          [{ name: '求值', command: 'check', cwd: '.', args: [], passWhen }],
          () => Promise.resolve(exited()),
          partial,
        ),
        /passWhen 求值失败/,
      );
      assert.equal(partial.passed, null);
      assert.equal(partial.checks.length, 1);
      assert.equal(partial.checks[0]?.passed, undefined);
    });
  }
});
