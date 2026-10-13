import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { scenarios, root } from '../support/environment.js';
import { openDatabase } from '../../src/modules/storage/index.js';
import { getRunDetails } from '../../src/modules/runs/index.js';

import { fileReady } from '../support/handshake.js';

const scenario = scenarios(async (env) => {
  await env.initialize();
});
scenario(
  'quality 执行真实检查并保存日志，可从项目外查询且零模型调用',
  async (env) => {
    await env.cli([
      'run',
      'global:quality',
      '验证项目',
      '--run-id',
      'quality-success',
    ]);
    assert.match(
      (await env.cli(['runs', 'list'])).stdout,
      /quality-success.*success/,
    );
    assert.match(
      (await env.cli(['runs', 'show', 'quality-success'], 0, env.home)).stdout,
      /quality-success/,
    );
    const logs = await env.cli(['runs', 'logs', 'quality-success']);
    assert.match(logs.stdout, /checked test/);
    assert.match(logs.stdout, /checked build/);
    const db = openDatabase({
      path: join(env.home, '.sofa/sofa.db'),
      scope: 'global',
    });
    try {
      const details = getRunDetails(db, 'quality-success');
      assert.ok(details);
      assert.equal(details.checks.length, 4);
      assert.equal(details.agentCalls.length, 0);
      assert.equal(details.run.status, 'success');
    } finally {
      db.close();
    }
    assert.equal(
      await readFile(join(env.repo, 'README.md'), 'utf8'),
      '# 测试项目\n',
    );
  },
);
scenario('检查失败保留真实日志和失败历史，后续运行可重新准入', async (env) => {
  await env.cli([
    'config',
    'set',
    'quality.checks.test.argv',
    JSON.stringify([
      process.execPath,
      '-e',
      'console.error("expected failure"); process.exit(7)',
    ]),
    '--project',
  ]);
  await env.cli(
    ['run', 'global:quality', '失败检查', '--run-id', 'quality-failure'],
    1,
  );
  assert.match(
    (await env.cli(['runs', 'logs', 'quality-failure'])).stdout,
    /expected failure/,
  );
  assert.match(
    (await env.cli(['runs', 'list'])).stdout,
    /quality-failure\tfail\t/,
  );
  await env.cli([
    'config',
    'set',
    'quality.checks.test.argv',
    JSON.stringify([process.execPath, '-e', 'console.log("fixed")']),
    '--project',
  ]);
  await env.cli(['run', 'global:quality', '重试', '--run-id', 'quality-fixed']);
});
scenario(
  '占位检查在准入前拒绝，不适用检查保留理由且 test 不能免除',
  async (env) => {
    await env.cli([
      'config',
      'set',
      'quality.checks.build.argv',
      '["echo","PLACEHOLDER build"]',
      '--project',
    ]);
    await env.cli(
      ['run', 'global:quality', '占位检查', '--run-id', 'placeholder'],
      2,
    );
    assert.doesNotMatch(
      (await env.cli(['runs', 'list'])).stdout,
      /placeholder/,
    );
    await env.cli([
      'config',
      'set',
      'quality.not_applicable',
      '{"build":"本场景不产出构建文件"}',
      '--project',
    ]);
    await env.cli([
      'run',
      'global:quality',
      '无需构建',
      '--run-id',
      'not-applicable',
    ]);
    await env.cli([
      'config',
      'set',
      'quality.not_applicable',
      '{"test":"不能跳过"}',
      '--project',
    ]);
    await env.cli(
      ['run', 'global:quality', '缺少必跑', '--run-id', 'missing-test'],
      2,
    );
  },
);

scenario(
  '取消清理期间工作树仍独占，第二次 SIGINT 升级后可重新运行',
  async (env) => {
    await env.cli([
      'config',
      'set',
      'quality.checks.test.argv',
      JSON.stringify([
        process.execPath,
        '-e',
        'process.on("SIGTERM",()=>require("node:fs").writeFileSync("term-ready","ready")); require("node:fs").writeFileSync("check-ready", "ready"); setInterval(()=>{},1000)',
      ]),
      '--project',
    ]);
    const running = env.start(process.execPath, [
      join(root, 'dist/main.js'),
      'run',
      'global:quality',
      '取消检查',
      '--run-id',
      'cancelled',
      '--cancel-grace-ms',
      '30000',
    ]);
    await fileReady(join(env.repo, 'check-ready'));
    running.signal('SIGINT');
    await fileReady(join(env.repo, 'term-ready'));
    await env.cli(
      ['run', 'global:quality', '清理中竞争', '--run-id', 'conflict'],
      2,
    );
    running.signal('SIGINT');
    assert.equal((await running.done).code, 130);
    assert.match(
      (await env.cli(['runs', 'list'])).stdout,
      /cancelled\tcancelled\t/,
    );
    await env.cli([
      'config',
      'set',
      'quality.checks.test.argv',
      JSON.stringify([process.execPath, '-e', 'console.log("after cancel")']),
      '--project',
    ]);
    await env.cli([
      'run',
      'global:quality',
      '取消后重试',
      '--run-id',
      'after-cancel',
    ]);
  },
);
scenario(
  '新建工作树只使用已提交基线，执行结果记录新树且原树改动保留',
  async (env) => {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(env.repo, 'uncommitted.txt'), '原树未提交资料');
    const target = join(env.state, 'new-worktree');
    await env.cli([
      'run',
      'global:quality',
      '新树检查',
      '--new-worktree',
      '--branch',
      'test-worktree',
      '--worktree-dir',
      target,
      '--run-id',
      'new-tree',
    ]);
    assert.equal(
      await readFile(join(env.repo, 'uncommitted.txt'), 'utf8'),
      '原树未提交资料',
    );
    await assert.rejects(readFile(join(target, 'uncommitted.txt')));
    assert.match(
      (await env.cli(['runs', 'show', 'new-tree'])).stdout,
      /new-worktree/,
    );
  },
);
