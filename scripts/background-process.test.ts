import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  assertRetroViews,
  backgroundCli,
  backgroundReady,
  builder,
  cli,
  config,
  object,
  retroExecutors,
  retroReport,
  review,
  setup,
  stopExecutor,
  waitForRetroArtifact,
} from './fixtures/harness.ts';

await test(
  '同 checkout 互斥且 SIGTERM 取消释放锁，原 run 可以恢复',
  { timeout: 15000 },
  async (t) => {
    const f = setup(t, []);
    config(f, {
      quality: [
        {
          name: '长检查',
          command: process.execPath,
          args: ['-e', 'setInterval(() => {}, 1000)'],
        },
      ],
    });
    const child = spawn(process.execPath, [cli, 'quality'], {
      cwd: f.checkout,
      env: f.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const ended = once(child, 'exit');
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        await ended;
      }
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    await new Promise<void>((resolve, reject) => {
      let progress = '';
      child.once('error', reject);
      child.stderr.on('data', (chunk: Buffer) => {
        progress += chunk.toString();
        if (progress.includes('检查 长检查')) resolve();
      });
    });
    const competing = f.run('quality');
    assert.equal(competing.code, 1);
    assert.match(competing.stderr, /checkout 正被使用/);
    child.kill('SIGTERM');
    await ended;
    assert.equal(child.exitCode, 143);
    const first = object(JSON.parse(output) as unknown);
    config(f, {
      quality: [
        {
          name: '恢复检查',
          command: process.execPath,
          args: ['-e', 'process.exit(0)'],
        },
      ],
    });
    const resumed = f.run('resume', String(first.runId));
    assert.equal(resumed.code, 0, resumed.stderr);
  },
);

await test('retro CLI 启动失败记录具体原因并允许按原运行补跑', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: { summary: '补跑', report: '启动失败后补跑成功', findings: [] },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const failed = await backgroundCli(f, t, ['retro', runId], {
    SOFA_FIXTURE_BACKGROUND_SPAWN: '1',
  }).result();
  assert.equal(failed.status, 'failed');
  assert.match(
    String(object(failed.state).error),
    /后台启动失败.*注入后台进程启动失败/,
  );
  assertRetroViews(f, runId, 'failed');
  assert.equal(retroExecutors(f).length, 0);
  const report = await retroReport(f, runId);
  assert.notEqual(report.claimId, object(failed.state).claimId);
  assert.equal(object(report.result).report, '启动失败后补跑成功');
});

await test('retro CLI 在请求进程退出且后台入口尚未就绪时仍复用认领', async (t) => {
  const executor: { pid?: number } = {};
  t.after(() => {
    if (executor.pid)
      stopExecutor({ parentPid: executor.pid, pid: executor.pid });
  });
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: { summary: '完成', report: '交接后的正式报告', findings: [] },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const pause = join(f.root, 'entry');
  const requested = await backgroundCli(f, t, ['retro', runId], {
    SOFA_FIXTURE_BACKGROUND_ENTRY: pause,
  }).result();
  await backgroundReady(() => existsSync(`${pause}.ready`));
  executor.pid = Number(readFileSync(`${pause}.ready`, 'utf8'));
  assert.equal(retroExecutors(f).length, 0);
  assert.equal(requested.status, 'running');
  assert.deepEqual(
    f.run('retro', runId).data,
    assertRetroViews(f, runId, 'running'),
  );
  writeFileSync(`${pause}.release`, '继续');
  const report = await retroReport(f, runId);
  assert.equal(object(report.result).report, '交接后的正式报告');
  assert.equal(retroExecutors(f).length, 1);
});

await test('retro CLI 通过 pnpm dev 源码入口启动后台角色并取得正式报告', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: { summary: '完成', report: '源码模式的正式报告', findings: [] },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const request = spawnSync(
    'pnpm',
    ['--dir', resolve('.'), 'dev', 'retro', runId],
    {
      cwd: f.checkout,
      env: f.env,
      encoding: 'utf8',
      timeout: 20000,
    },
  );
  assert.ifError(request.error);
  assert.equal(request.status, 0, request.stderr);
  await waitForRetroArtifact(f, runId, 'reported');
  const shown = assertRetroViews(f, runId, 'reported');
  assert.equal(
    object(object(shown.report).result).report,
    '源码模式的正式报告',
  );
  assert.equal(retroExecutors(f).length, 1);
});

await test('retro CLI 进程创建成功但后台入口缺失时记录具体错误且可补跑', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: { summary: '补跑', report: '入口修复后的正式报告', findings: [] },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  await backgroundCli(f, t, ['retro', runId], {
    SOFA_FIXTURE_BACKGROUND_MISSING: '1',
  }).result();
  await waitForRetroArtifact(f, runId, 'failed');
  const failed = assertRetroViews(f, runId, 'failed');
  assert.match(String(object(failed.state).error), /后台启动失败/);
  assert.match(String(object(failed.state).error), /MODULE_NOT_FOUND/);
  assert.match(
    String(object(failed.state).error),
    /background-main\.js\.missing\.js/,
  );
  assert.equal(retroExecutors(f).length, 0);
  const report = await retroReport(f, runId);
  assert.notEqual(report.claimId, object(failed.state).claimId);
  assert.equal(object(report.result).report, '入口修复后的正式报告');
});

await test('retro CLI 区分后台入口未处理异常与没有错误依据的进程中断', async (t) => {
  for (const outcome of ['throw', 'kill', 'quiet']) {
    await t.test(outcome, async (t) => {
      const f = setup(t, [
        { role: 'builder', output: builder('完成', '实现功能') },
        { role: 'reviewer', output: review() },
        {
          role: 'retro',
          output: {
            summary: '补跑',
            report: '入口退出后补跑成功',
            findings: [],
          },
        },
      ]);
      const built = f.run('build', '实施任务');
      assert.equal(built.code, 0, built.stderr);
      const runId = String(built.data.runId);
      await backgroundCli(f, t, ['retro', runId], {
        SOFA_FIXTURE_BACKGROUND_ENTRY_OUTCOME: outcome,
      }).result();
      const status = outcome === 'throw' ? 'failed' : 'interrupted';
      if (status === 'failed') await waitForRetroArtifact(f, runId, 'failed');
      else
        await backgroundReady(
          () => f.run('show', runId, '--retro').data.status === 'interrupted',
        );
      const stopped = assertRetroViews(f, runId, status);
      if (outcome === 'throw')
        assert.match(
          String(object(stopped.state).error),
          /注入后台入口初始化异常/,
        );
      else assert.equal(object(stopped.state).error, null);
      assert.equal(retroExecutors(f).length, 0);
      const report = await retroReport(f, runId);
      assert.notEqual(report.claimId, object(stopped.state).claimId);
      assert.equal(object(report.result).report, '入口退出后补跑成功');
    });
  }
});
