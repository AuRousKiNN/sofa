import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  assertRetroViews,
  backgroundCli,
  backgroundReady,
  builder,
  object,
  retroExecutors,
  retroReport,
  review,
  setup,
  stopExecutor,
  waitForRetroArtifact,
} from './fixtures/harness.ts';
import {
  executorLeaseName,
  reportFileName,
  stateFileName,
  temporarySuffix,
} from '../src/modules/history/artifacts.ts';

await test('retro CLI 保留未知存活认领，确认执行者退出后并发补跑仅产生一个执行者', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      waitForFile: 'first-release',
      output: { summary: '旧执行', report: '旧报告', findings: [] },
    },
    {
      role: 'retro',
      waitForFile: 'retry-release',
      output: { summary: '补跑', report: '中断后的正式报告', findings: [] },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  await backgroundCli(f, t, ['retro', runId]).result();
  await backgroundReady(() => retroExecutors(f).length === 1);
  const active = assertRetroViews(f, runId, 'running');
  const state = object(active.state);
  const directory = join(f.home, '.sofa', 'runs', runId, 'retro');
  const lease = join(directory, executorLeaseName(String(state.lease)));
  const before = readFileSync(join(directory, stateFileName), 'utf8');
  // 模拟无法访问执行锁；不能将未知状态视为进程退出。
  renameSync(lease, `${lease}.unavailable`);
  assertRetroViews(f, runId, 'unknown');
  assert.deepEqual(f.run('retro', runId).data, {
    ...active,
    status: 'unknown',
  });
  assert.equal(readFileSync(join(directory, stateFileName), 'utf8'), before);
  assert.equal(retroExecutors(f).length, 1);
  renameSync(`${lease}.unavailable`, lease);
  assertRetroViews(f, runId, 'running');
  stopExecutor(retroExecutors(f)[0]!);
  await backgroundReady(
    () => f.run('show', runId, '--retro').data.status === 'interrupted',
  );
  assertRetroViews(f, runId, 'interrupted');
  const retried = await Promise.all(
    [0, 1].map(() => backgroundCli(f, t, ['retro', runId]).result()),
  );
  await backgroundReady(() => retroExecutors(f).length === 2);
  assert.equal(retroExecutors(f).length, 2);
  assert.equal(retried[0]?.status, 'running');
  assert.equal(retried[1]?.status, 'running');
  const retry = assertRetroViews(f, runId, 'running');
  assert.notEqual(object(retry.state).claimId, state.claimId);
  writeFileSync(join(f.checkout, 'retry-release'), '继续');
  const report = await retroReport(f, runId);
  assert.equal(object(report.result).report, '中断后的正式报告');
});

await test('retro CLI 发布期间忽略临时报告，正式报告优先残留认领并立即复用', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: { summary: '完成', report: '原子发布的实际正文', findings: [] },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const pause = join(f.root, 'publication');
  await backgroundCli(f, t, ['retro', runId], {
    SOFA_FIXTURE_BACKGROUND_PUBLICATION: pause,
  }).result();
  await backgroundReady(() => existsSync(`${pause}.ready`));
  const directory = join(f.home, '.sofa', 'runs', runId, 'retro');
  assert.ok(
    readdirSync(directory).some(
      (name) =>
        name.startsWith(`.${reportFileName}.`) &&
        name.endsWith(temporarySuffix),
    ),
  );
  assert.equal(existsSync(join(directory, reportFileName)), false);
  const pending = assertRetroViews(f, runId, 'running');
  assert.equal(pending.report, null);
  assert.deepEqual(f.run('retro', runId).data, pending);
  writeFileSync(`${pause}.release`, '继续');
  await waitForRetroArtifact(f, runId, 'reported');
  const shown = assertRetroViews(f, runId, 'reported');
  assert.equal(
    object(object(shown.report).result).report,
    '原子发布的实际正文',
  );
  assert.equal(
    object(JSON.parse(readFileSync(join(directory, stateFileName), 'utf8')))
      .status,
    'claimed',
  );
  assert.deepEqual(f.run('retro', runId).data, shown);
  assert.equal(retroExecutors(f).length, 1);
});

await test('retro CLI 并发重新认领后拒绝迟到的错误和结果，保留新执行及正式报告', async (t) => {
  for (const scenario of [
    { fail: true, beforeReport: true, name: '新认领期间的迟到错误' },
    { fail: true, beforeReport: false, name: '报告发布后的迟到错误' },
    { fail: false, beforeReport: false, name: '报告发布后的迟到结果' },
  ]) {
    const { fail, beforeReport } = scenario;
    await t.test(scenario.name, async (t) => {
      const f = setup(t, [
        { role: 'builder', output: builder('完成', '实现功能') },
        { role: 'reviewer', output: review() },
        {
          role: 'retro',
          fail,
          output: { summary: '旧执行', report: '迟到旧报告', findings: [] },
        },
        {
          role: 'retro',
          waitForFile: 'retry-release',
          output: { summary: '新执行', report: '保留的新报告', findings: [] },
        },
      ]);
      const built = f.run('build', '实施任务');
      assert.equal(built.code, 0, built.stderr);
      const runId = String(built.data.runId);
      const pause = join(f.root, 'late-mutation');
      await backgroundCli(f, t, ['retro', runId], {
        SOFA_FIXTURE_BACKGROUND_MUTATION: pause,
      }).result();
      await backgroundReady(() => existsSync(`${pause}.ready`));
      const interrupted = assertRetroViews(f, runId, 'interrupted');
      const retried = await Promise.all(
        [0, 1].map(() => backgroundCli(f, t, ['retro', runId]).result()),
      );
      assert.equal(retried[0]?.status, 'running');
      assert.equal(retried[1]?.status, 'running');
      await backgroundReady(() => retroExecutors(f).length === 2);
      const active = assertRetroViews(f, runId, 'running');
      assert.notEqual(
        object(active.state).claimId,
        object(interrupted.state).claimId,
      );
      // 错误在新认领期间到达；结果在新报告发布后到达。
      if (beforeReport) {
        writeFileSync(`${pause}.release`, '继续');
        await backgroundReady(() => existsSync(`${pause}.done`));
        assertRetroViews(f, runId, 'running');
      }
      writeFileSync(join(f.checkout, 'retry-release'), '继续');
      const report = await retroReport(f, runId);
      if (!beforeReport) writeFileSync(`${pause}.release`, '继续');
      assert.equal(object(report.result).report, '保留的新报告');
      assert.equal(report.claimId, object(active.state).claimId);
      await backgroundReady(() => existsSync(`${pause}.done`));
      assert.deepEqual(
        object(assertRetroViews(f, runId, 'reported').report),
        report,
      );
      assert.equal(retroExecutors(f).length, 2);
    });
  }
});

await test('retro CLI 不同运行的同一角色分别认领并独立发布报告', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成一', '实现功能一') },
    { role: 'reviewer', output: review() },
    { role: 'builder', output: builder('完成二', '实现功能二') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      waitForFile: 'release-first',
      output: { summary: '一', report: '第一份报告', findings: [] },
    },
    {
      role: 'retro',
      output: { summary: '二', report: '第二份报告', findings: [] },
    },
  ]);
  const first = f.run('build', '实施任务一'),
    second = f.run('build', '实施任务二');
  assert.equal(first.code, 0, first.stderr);
  assert.equal(second.code, 0, second.stderr);
  const firstId = String(first.data.runId),
    secondId = String(second.data.runId);
  assert.equal(f.run('retro', firstId).code, 0);
  await backgroundReady(() => retroExecutors(f).length === 1);
  const pending = assertRetroViews(f, firstId, 'running');
  const secondReport = await retroReport(f, secondId);
  assert.equal(secondReport.runId, secondId);
  assert.notEqual(secondReport.claimId, object(pending.state).claimId);
  assert.notEqual(
    object(assertRetroViews(f, secondId, 'reported').report).claimId,
    object(pending.state).claimId,
  );
  assert.deepEqual(assertRetroViews(f, firstId, 'running'), pending);
  writeFileSync(join(f.checkout, 'release-first'), '继续');
  const firstReport = await retroReport(f, firstId);
  assert.equal(firstReport.runId, firstId);
  assert.equal(object(firstReport.result).report, '第一份报告');
  assert.equal(object(secondReport.result).report, '第二份报告');
  assert.equal(retroExecutors(f).length, 2);
});

await test('retro CLI 并发查询已中断执行者时不互相误报存活且仍能并发补跑', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      waitForFile: 'first-release',
      output: { summary: '旧执行', report: '旧报告', findings: [] },
    },
    {
      role: 'retro',
      waitForFile: 'retry-release',
      output: {
        summary: '补跑',
        report: '并发查询期间补跑的正式报告',
        findings: [],
      },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  assert.equal(f.run('retro', runId).code, 0);
  await backgroundReady(() => retroExecutors(f).length === 1);
  assertRetroViews(f, runId, 'running');
  stopExecutor(retroExecutors(f)[0]!);
  await backgroundReady(
    () => f.run('show', runId, '--retro').data.status === 'interrupted',
  );
  const interrupted = assertRetroViews(f, runId, 'interrupted');
  const pause = join(f.root, 'query-probe');
  const firstQuery = backgroundCli(f, t, ['show', runId, '--retro', '--json'], {
    SOFA_FIXTURE_BACKGROUND_PROBE: pause,
  });
  await backgroundReady(() => existsSync(`${pause}.ready`));
  // 首个查询仍持有探测锁；其他查询必须继续识别已中断状态。
  assert.deepEqual(assertRetroViews(f, runId, 'interrupted'), interrupted);
  const requests = await Promise.all(
    [0, 1].map(() => backgroundCli(f, t, ['retro', runId]).result()),
  );
  for (const request of requests) assert.equal(request.status, 'running');
  await backgroundReady(() => retroExecutors(f).length === 2);
  const active = assertRetroViews(f, runId, 'running');
  assert.notEqual(
    object(active.state).claimId,
    object(interrupted.state).claimId,
  );
  writeFileSync(`${pause}.release`, '继续');
  assert.deepEqual(await firstQuery.result(), interrupted);
  writeFileSync(join(f.checkout, 'retry-release'), '继续');
  const report = await retroReport(f, runId);
  assert.equal(report.claimId, object(active.state).claimId);
  assert.equal(object(report.result).report, '并发查询期间补跑的正式报告');
  assert.equal(retroExecutors(f).length, 2);
});
