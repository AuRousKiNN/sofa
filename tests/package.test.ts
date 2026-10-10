import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { repositoryPath } from './probe-support.js';

await test('实际主包 tarball 包含构建入口与类型，排除独立工作流及开发源码', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-package-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const archive = join(directory, 'sofa.tgz');
  const packed = spawnSync('pnpm', ['pack', '--out', archive], {
    cwd: repositoryPath,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(packed.error, undefined);
  assert.equal(packed.signal, null);
  assert.equal(packed.status, 0, packed.stderr || packed.stdout);
  const listed = spawnSync('tar', ['-tzf', archive], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(listed.error, undefined);
  assert.equal(listed.status, 0, listed.stderr);
  const paths = listed.stdout
    .trim()
    .split('\n')
    .map((path) => path.replace(/^package\//, ''));
  for (const required of [
    'package.json',
    'dist/main.js',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/workflow-contract.d.ts',
    'dist/modules/cli/index.js',
  ])
    assert.ok(paths.includes(required), `缺少发布文件：${required}`);
  for (const path of paths) {
    assert.ok(
      /^(dist\/|package.json$|README(?:\.[^/]+)?$|LICENSE(?:\.[^/]+)?$)/i.test(
        path,
      ),
      `意外发布文件：${path}`,
    );
    assert.ok(
      !/^(dist\/)?(workflows|tests|scripts|node_modules)(\/|$)/.test(path),
      `开发资料不应发布：${path}`,
    );
    if (path.startsWith('dist/')) {
      assert.ok(/\.(js|d\.ts|js\.map)$/.test(path), `非构建产物：${path}`);
      assert.ok(!path.includes('.test.'), `测试产物不应发布：${path}`);
    }
  }
  const extracted = spawnSync('tar', ['-xzf', archive, '-C', directory], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(extracted.error, undefined);
  assert.equal(extracted.status, 0, extracted.stderr);
  const manifest: unknown = JSON.parse(
    readFileSync(join(directory, 'package/package.json'), 'utf8'),
  );
  assert.ok(typeof manifest === 'object' && manifest !== null);
  assert.ok(
    'bin' in manifest &&
      typeof manifest.bin === 'object' &&
      manifest.bin !== null,
  );
  assert.ok('sofa' in manifest.bin && manifest.bin.sofa === './dist/main.js');
  assert.ok('types' in manifest && manifest.types === './dist/index.d.ts');
  assert.ok(
    'exports' in manifest &&
      typeof manifest.exports === 'object' &&
      manifest.exports !== null,
  );
  assert.ok(
    '.' in manifest.exports &&
      typeof manifest.exports['.'] === 'object' &&
      manifest.exports['.'] !== null,
  );
  assert.deepEqual(manifest.exports['.'], {
    types: './dist/index.d.ts',
    import: './dist/index.js',
  });
  const entry = readFileSync(join(directory, 'package/dist/main.js'), 'utf8');
  assert.ok(entry.startsWith('#!/usr/bin/env node'));
});
