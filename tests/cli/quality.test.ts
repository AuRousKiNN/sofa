import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { scenarios, root, bounded } from '../support/environment.js';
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
    assert.equal((await bounded(running.done, 10_000)).code, 130);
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

scenario('显式 cwd 选择执行树，请求文件仍从启动目录读取', async (env) => {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(env.home, 'request.md'), '启动目录的质量请求');
  await writeFile(join(env.repo, 'request.md'), '执行目录的同名请求');
  await env.cli(
    [
      'run',
      'global:quality',
      './request.md',
      '--cwd',
      '../repo',
      '--run-id',
      'cwd-request',
    ],
    0,
    env.home,
  );
  const logs = (await env.cli(['runs', 'logs', 'cwd-request'], 0, env.home))
    .stdout;
  assert.match(logs, /启动目录的质量请求/);
  assert.doesNotMatch(logs, /执行目录的同名请求/);
  const db = openDatabase({
    path: join(env.home, '.sofa/sofa.db'),
    scope: 'global',
  });
  try {
    const details = getRunDetails(db, 'cwd-request');
    assert.ok(details);
    assert.equal(details.run.workspacePath, env.repo);
    assert.equal(details.contexts[0]?.snapshot.startupDirectory, env.home);
    assert.equal(details.checks.length, 4);
    assert.ok(details.checks.every(({ check }) => check.cwd === env.repo));
  } finally {
    db.close();
  }
});

scenario(
  '新工作树准备失败保留现场和日志，跳过后续命令且释放执行树',
  async (env) => {
    await env.cli([
      'config',
      'set',
      'workspace.prepare',
      JSON.stringify([
        [
          process.execPath,
          '-e',
          'require("node:fs").writeFileSync("prepared.txt", "保留现场"); console.error("prepare failed"); process.exit(9)',
        ],
        [
          process.execPath,
          '-e',
          'require("node:fs").writeFileSync("unexpected.txt", "不应执行")',
        ],
      ]),
      '--project',
    ]);
    const target = join(env.state, 'failed-tree');
    await env.cli(
      [
        'run',
        'global:quality',
        '准备失败',
        '--new-worktree',
        '--branch',
        'prepare-failure',
        '--worktree-dir',
        target,
        '--run-id',
        'prepare-failed',
      ],
      1,
    );
    assert.equal(
      await readFile(join(target, 'prepared.txt'), 'utf8'),
      '保留现场',
    );
    await assert.rejects(readFile(join(target, 'unexpected.txt')), {
      code: 'ENOENT',
    });
    assert.match(
      (await env.cli(['runs', 'logs', 'prepare-failed'])).stdout,
      /prepare failed/,
    );
    const db = openDatabase({
      path: join(env.home, '.sofa/sofa.db'),
      scope: 'global',
    });
    try {
      const details = getRunDetails(db, 'prepare-failed');
      assert.ok(details);
      assert.equal(details.run.status, 'fail');
      assert.equal(details.phases.length, 0);
      assert.equal(details.checks.length, 0);
      assert.equal(details.agentCalls.length, 0);
      assert.ok(
        details.diagnostics.some((item) => item.location === 'prepare'),
      );
    } finally {
      db.close();
    }
    // 已有工作树跳过 prepare；成功运行同时证明失败收尾已释放锁。
    await env.cli([
      'run',
      'global:quality',
      '继续使用现场',
      '--cwd',
      target,
      '--run-id',
      'after-prepare',
    ]);
    assert.match(
      (await env.cli(['runs', 'list'])).stdout,
      /prepare-failed\tfail\t/,
    );
  },
);

scenario(
  'SIGTERM 中断活动检查返回 143，运行中查询只呈现已存事实',
  async (env) => {
    await env.cli([
      'config',
      'set',
      'quality.checks.test.argv',
      JSON.stringify([
        process.execPath,
        '-e',
        'console.log("visible before cancellation"); require("node:fs").writeFileSync("term-check-ready", "ready"); setInterval(()=>{},1000)',
      ]),
      '--project',
    ]);
    const running = env.start(process.execPath, [
      join(root, 'dist/main.js'),
      'run',
      'global:quality',
      '终止检查',
      '--run-id',
      'term-cancel',
    ]);
    await fileReady(join(env.repo, 'term-check-ready'));
    assert.match(
      (await env.cli(['runs', 'list'], 0, env.home)).stdout,
      /term-cancel\trunning\t/,
    );
    assert.match(
      (await env.cli(['runs', 'logs', 'term-cancel'], 0, env.home)).stdout,
      /visible before cancellation/,
    );
    running.signal('SIGTERM');
    assert.equal((await bounded(running.done, 10_000)).code, 143);
    assert.match(
      (await env.cli(['runs', 'list'])).stdout,
      /term-cancel\tcancelled\t/,
    );
    await env.cli([
      'config',
      'set',
      'quality.checks.test.argv',
      JSON.stringify([process.execPath, '-e', 'console.log("recovered")']),
      '--project',
    ]);
    await env.cli([
      'run',
      'global:quality',
      '终止后重试',
      '--run-id',
      'after-term',
    ]);
  },
);

scenario('finish 已确认时收到 SIGTERM 仍保留完成结果', async (env) => {
  const { writeFile } = await import('node:fs/promises');
  // 合法工作流在 finish 后等待终端信号，固定晚到取消的窗口，避免依赖时间碰运气。
  await writeFile(
    join(env.home, '.sofa/workflow/finish-boundary.ts'),
    `
export default async function(ctx) {
  await ctx.phase({name:'done', kind:'engineer', owner:'engineer', description:'完成边界'}, async () => {});
  const result = await ctx.finish();
  await new Promise(resolve => {
    const keepAlive = setInterval(() => {}, 1000);
    process.once('SIGTERM', () => { clearInterval(keepAlive); resolve(); });
    console.log('FINISH_CONFIRMED');
  });
  return result;
}
`,
  );
  const running = env.start(process.execPath, [
    join(root, 'dist/main.js'),
    'run',
    'global:finish-boundary',
    '--run-id',
    'finished-before-term',
  ]);
  await running.ready(/FINISH_CONFIRMED/);
  running.signal('SIGTERM');
  assert.equal((await bounded(running.done, 10_000)).code, 0);
  assert.match(
    (await env.cli(['runs', 'list'])).stdout,
    /finished-before-term\tsuccess\t/,
  );
  await env.cli([
    'run',
    'global:quality',
    '完成后重试',
    '--run-id',
    'after-finish',
  ]);
});
