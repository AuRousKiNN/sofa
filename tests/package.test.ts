import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { repositoryPath, successfulNode } from './probe-support.js';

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
      assert.ok(
        /\.(js|d\.ts|js\.map)$/.test(path) ||
          /^dist\/modules\/storage\/migrations\/(global|project)\/\d{14}_[^/]+\/migration\.sql$/.test(
            path,
          ),
        `非构建产物：${path}`,
      );
      assert.ok(!path.includes('.test.'), `测试产物不应发布：${path}`);
    }
  }
  for (const scope of ['global', 'project']) {
    for (const migration of readdirSync(
      join(repositoryPath, 'src/modules/storage/migrations', scope),
    )) {
      assert.ok(
        paths.includes(
          `dist/modules/storage/migrations/${scope}/${migration}/migration.sql`,
        ),
      );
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
  // 从解包后的产物解析已安装依赖，验证迁移资源无需仓库源码即可初始化。
  symlinkSync(
    join(repositoryPath, 'node_modules'),
    join(directory, 'package/node_modules'),
    'dir',
  );
  assert.match(
    successfulNode(
      [join(directory, 'package/dist/main.js'), '--help'],
      directory,
    ),
    /Usage: sofa/,
  );
  // 编译解包后的公开类型入口，验证声明依赖完整，不枚举内部声明文件。
  const consumerPath = join(directory, 'consumer.mts');
  writeFileSync(consumerPath, "export type * from './package/dist/index.js';");
  successfulNode(
    [
      join(repositoryPath, 'node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--strict',
      '--target',
      'ES2024',
      '--module',
      'NodeNext',
      '--types',
      'node',
      '--typeRoots',
      join(repositoryPath, 'node_modules/@types'),
      consumerPath,
    ],
    directory,
  );
  // 以下内部 Module Interface 仅作为打包集成测试接缝，不属于 package exports。
  const configurationUrl = pathToFileURL(
    join(directory, 'package/dist/modules/configuration/index.js'),
  ).href;
  const storageUrl = pathToFileURL(
    join(directory, 'package/dist/modules/storage/index.js'),
  ).href;
  const processesUrl = pathToFileURL(
    join(directory, 'package/dist/modules/processes/index.js'),
  ).href;
  const coordinationUrl = pathToFileURL(
    join(directory, 'package/dist/modules/coordination/index.js'),
  ).href;
  const runsUrl = pathToFileURL(
    join(directory, 'package/dist/modules/runs/index.js'),
  ).href;
  successfulNode(
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    import { openDatabase } from ${JSON.stringify(storageUrl)};
    import { createConfiguration } from ${JSON.stringify(configurationUrl)};
    import { createProcessScope } from ${JSON.stringify(processesUrl)};
    import { listResourceOccupancies } from ${JSON.stringify(coordinationUrl)};
    import { startRun, finishRun, getRun, listRunEvents } from ${JSON.stringify(runsUrl)};
    for (const scope of ['global', 'project']) {
      const database = openDatabase({ scope, path: ${JSON.stringify(directory)} + '/' + scope + '.db' });
      database.close();
    }
    const database = openDatabase({ scope: 'global', path: ${JSON.stringify(directory)} + '/global.db' });
    const configuration = createConfiguration({ globalDatabase: database });
    configuration.set('global', 'codex.fast_mode', true);
    assert.equal(configuration.snapshot({}, { requireQuality: false }).values.codex.fast_mode, true);
    const scope = createProcessScope({ database, runId: '发布包验证' });
    try {
      const started = startRun(database, { host: scope.host, projectId: '发布项目', workspacePath: ${JSON.stringify(directory)}, workflow: 'global:quality', mode: 'create' });
      assert.equal(started.status, 'started');
      assert.equal(getRun(database, scope.host.runId).status, 'running');
      assert.equal(listResourceOccupancies(database).length, 2);
      const child = await scope.start({ file: process.execPath, args: ['-e', 'process.exit(0)'], cwd: ${JSON.stringify(directory)}, timeoutMs: 5000 });
      const result = await child.wait();
      assert.equal(result.status, 'exited');
      assert.equal(result.exitCode, 0);
      const closure = await scope.close();
      assert.equal(closure.childrenExited, true);
      const finished = finishRun(database, { host: scope.host, closure, outcome: { status: 'success', reason: null } });
      assert.equal(finished.status, 'finished');
      assert.equal(finished.releasedCount, 2);
      assert.equal(getRun(database, scope.host.runId).status, 'success');
      assert.deepEqual(listRunEvents(database, scope.host.runId).map(event => event.status), ['running', 'success']);
      assert.deepEqual(listResourceOccupancies(database), []);
    } finally {
      await scope.close({ force: true });
      database.close();
    }
  `,
    ],
    directory,
  );
});
