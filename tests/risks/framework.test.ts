import assert from 'node:assert/strict';
import { readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scenarios, root } from '../support/environment.js';
import { fileReady } from '../support/handshake.js';

const scenario = scenarios();
for (const mode of ['assert', 'restore', 'cleanup']) {
  scenario(
    `框架在 ${mode} 失败时保存现场，并继续或明确跳过后续场景`,
    async (env) => {
      env.env.SOFA_TEST_PROBE = mode;
      const result = await env.command(process.execPath, [
        '--import',
        join(root, 'node_modules/tsx/dist/loader.mjs'),
        '--test',
        '--test-reporter=tap',
        join(root, 'tests/support/framework-probe.ts'),
      ]);
      assert.equal(result.code, 1);
      const directory = /probe-directory=(.+)/.exec(result.stdout)?.[1];
      assert.ok(directory);
      try {
        const failures = await readdir(join(directory, 'failures'));
        assert.ok(failures.length > 0);
        const evidence = await readFile(
          join(directory, 'failures', failures[0] ?? '', 'failure.json'),
          'utf8',
        );
        if (mode === 'assert') {
          assert.match(evidence, /probe-output/);
          assert.match(result.stdout, /ok 2 - probe-second/);
          assert.equal(
            await readFile(
              join(
                directory,
                'failures',
                failures[0] ?? '',
                'state/repo/baseline',
              ),
              'utf8',
            ),
            'dirty',
          );
        } else assert.match(result.stdout, /SKIP 未执行/);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
}
scenario(
  '原生 runner 最多同时运行两个文件，各文件环境隔离并按握手推进',
  async (env) => {
    const rendezvous = join(env.state, 'parallel');
    await mkdir(rendezvous);
    const files: string[] = [];
    for (const id of ['a', 'b', 'c']) {
      const file = join(rendezvous, `${id}.test.ts`);
      files.push(file);
      await writeFile(
        file,
        `import { parallelProbe } from ${JSON.stringify(pathToFileURL(join(root, 'tests/support/parallel-probe.ts')).href)}; parallelProbe(${JSON.stringify(id)}, ${JSON.stringify(rendezvous)});`,
      );
    }
    const runner = env.start(process.execPath, [
      '--import',
      join(root, 'node_modules/tsx/dist/loader.mjs'),
      '--test',
      '--test-concurrency=2',
      ...files,
    ]);
    await Promise.all([
      fileReady(join(rendezvous, 'a.ready')),
      fileReady(join(rendezvous, 'b.ready')),
    ]);
    assert.deepEqual(
      (await readdir(rendezvous))
        .filter((name) => name.endsWith('.ready'))
        .sort(),
      ['a.ready', 'b.ready'],
    );
    await writeFile(join(rendezvous, 'a.continue'), 'continue');
    await fileReady(join(rendezvous, 'c.ready'));
    const identities = await Promise.all(
      ['a', 'b', 'c'].map((id) =>
        readFile(join(rendezvous, `${id}.ready`), 'utf8'),
      ),
    );
    assert.equal(new Set(identities).size, 3);
    await writeFile(join(rendezvous, 'b.continue'), 'continue');
    await writeFile(join(rendezvous, 'c.continue'), 'continue');
    const result = await runner.done;
    assert.equal(result.code, 0, result.stdout + result.stderr);
  },
);
scenario('原生用例名称筛选只执行命中的场景', async (env) => {
  env.env.SOFA_TEST_PROBE = 'assert';
  const result = await env.command(process.execPath, [
    '--import',
    join(root, 'node_modules/tsx/dist/loader.mjs'),
    '--test',
    '--test-name-pattern=probe-second',
    join(root, 'tests/support/framework-probe.ts'),
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /probe-second/);
  assert.doesNotMatch(result.stdout, /expected assertion failure/);
});
