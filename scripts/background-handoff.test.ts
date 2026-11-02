import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  array,
  assertRetroViews,
  backgroundCli,
  backgroundControl,
  backgroundReady,
  builder,
  config,
  issue,
  object,
  retroExecutors,
  retroReport,
  review,
  setup,
  waitForRetroArtifact,
} from './fixtures/harness.ts';

await test('build CLI 成功收尾后自动复盘两种业务终局并保持原退出码', async (t) => {
  for (const passed of [true, false]) {
    await t.test(passed ? '验收通过' : '修复耗尽', async (t) => {
      const f = setup(
        t,
        [
          { role: 'builder', output: builder('完成', '实现功能') },
          { role: 'reviewer', output: review(passed) },
          {
            role: 'retro',
            output: {
              summary: '自动复盘',
              report: '原运行调查完成。',
              findings: [],
            },
          },
        ],
        0,
        true,
      );
      const built = f.run('build', '实施任务');
      assert.equal(built.code, passed ? 0 : 1, built.stderr);
      assert.equal(built.data.status, 'completed');
      assert.equal(built.data.acceptance, passed ? 'passed' : 'failed');
      const runId = String(built.data.runId);
      assert.notEqual(f.run('show', runId, '--retro').data.status, 'none');
      await waitForRetroArtifact(f, runId, 'reported');
      const shown = assertRetroViews(f, runId, 'reported');
      assert.equal(
        object(object(shown.report).result).report,
        '原运行调查完成。',
      );
      assert.equal(object(shown.report).runId, runId);
      assert.equal(retroExecutors(f).length, 1);
      assert.equal(f.run('retro', runId).code, 0);
      assert.equal(retroExecutors(f).length, 1);
    });
  }
});

await test(
  'build CLI 不等待后台就绪，原配置复盘期间下一次 build 可交付且文件不被写回',
  { timeout: 20000 },
  async (t) => {
    const f = setup(
      t,
      [
        { role: 'builder', output: builder('首次完成', '首次实现') },
        { role: 'reviewer', output: review() },
        {
          role: 'retro',
          waitForFile: 'release-first-retro',
          output: { summary: '首次复盘', report: '原运行报告。', findings: [] },
        },
        {
          role: 'builder',
          writes: { 'README.md': '下一次 build 的新文件内容\n' },
          output: builder('再次完成', '后续实现'),
        },
        { role: 'reviewer', output: review() },
        {
          role: 'retro',
          output: {
            summary: '再次复盘',
            report: '后续运行报告。',
            findings: [],
          },
        },
      ],
      0,
      true,
    );
    config(f, {
      roles: {
        retro: { model: 'original-model', promptFile: 'retro-prompt.md' },
      },
    });
    writeFileSync(join(f.checkout, 'retro-prompt.md'), '原运行已校验指令');
    f.git('add', '.');
    f.git('commit', '-qm', '配置复盘快照');
    const pause = join(f.root, 'before-background');
    t.after(() => {
      if (existsSync(f.root)) writeFileSync(`${pause}.release`, '继续');
    });
    const first = await backgroundCli(f, t, ['build', '首次任务'], {
      SOFA_FIXTURE_BACKGROUND_ENTRY: pause,
    }).result();
    assert.equal(first.status, 'completed');
    const firstId = String(first.runId);
    await backgroundReady(() => existsSync(`${pause}.ready`));
    assert.equal(retroExecutors(f).length, 0);
    const pending = assertRetroViews(f, firstId, 'running');
    assert.deepEqual(f.run('retro', firstId).data, pending);
    writeFileSync(join(f.checkout, 'retro-prompt.md'), '后续工作区的新指令');
    f.git('add', '.');
    f.git('commit', '-qm', '修改复盘提示词');
    writeFileSync(`${pause}.release`, '继续');
    await backgroundReady(() =>
      readFileSync(f.trace, 'utf8').includes('"role":"retro","input"'),
    );
    const original = retroExecutors(f)[0]!;
    assert.match(String(original.instructions), /原运行已校验指令/);
    assert.doesNotMatch(String(original.instructions), /后续工作区的新指令/);
    assert.equal(
      object(object(pending.state).settings).model,
      'original-model',
    );
    const second = f.run('build', '后续任务');
    assert.equal(second.code, 0, second.stderr);
    assert.notEqual(second.data.runId, firstId);
    assertRetroViews(f, firstId, 'running');
    writeFileSync(join(f.checkout, 'release-first-retro'), '继续');
    for (const runId of [firstId, String(second.data.runId)]) {
      await waitForRetroArtifact(f, runId, 'reported');
      assertRetroViews(f, runId, 'reported');
    }
    assert.equal(
      readFileSync(join(f.checkout, 'README.md'), 'utf8'),
      '下一次 build 的新文件内容\n',
    );
    assert.equal(retroExecutors(f).length, 2);
  },
);

await test(
  'build CLI 自动交接与手动补跑竞争时复用先完成的认领和报告',
  { timeout: 20000 },
  async (t) => {
    const f = setup(
      t,
      [
        { role: 'builder', output: builder('完成', '实现功能') },
        { role: 'reviewer', output: review() },
        {
          role: 'retro',
          output: {
            summary: '手动先完成',
            report: '唯一正式报告。',
            findings: [],
          },
        },
      ],
      0,
      true,
    );
    const pause = join(f.root, 'auto-request');
    const auto = backgroundCli(f, t, ['build', '实施任务'], {
      SOFA_FIXTURE_AUTO_RETRO_REQUEST: pause,
    });
    await backgroundReady(() => existsSync(`${pause}.ready`));
    const runId = String(object(array(f.run('runs').raw)[0]).id);
    const report = await retroReport(f, runId);
    writeFileSync(`${pause}.release`, '继续');
    const built = await auto.result();
    assert.equal(built.runId, runId);
    assert.equal(built.status, 'completed');
    assert.equal(built.acceptance, 'passed');
    assert.deepEqual(
      object(assertRetroViews(f, runId, 'reported').report),
      report,
    );
    assert.equal(retroExecutors(f).length, 1);
  },
);

await test('build CLI 自动交接失败不改变验收及退出结果，无记录或失败记录均可补跑', async (t) => {
  for (const failure of ['storage', 'spawn', 'entry']) {
    await t.test(failure, async (t) => {
      const f = setup(
        t,
        [
          { role: 'builder', output: builder('完成', '实现功能') },
          { role: 'reviewer', output: review() },
          {
            role: 'retro',
            output: {
              summary: '补跑完成',
              report: '手动补跑报告。',
              findings: [],
            },
          },
        ],
        0,
        failure !== 'storage',
      );
      const built = await backgroundCli(f, t, ['build', '实施任务'], {
        ...(failure === 'spawn' ? { SOFA_FIXTURE_BACKGROUND_SPAWN: '1' } : {}),
        ...(failure === 'entry'
          ? { SOFA_FIXTURE_BACKGROUND_MISSING: '1' }
          : {}),
      }).result();
      assert.equal(built.status, 'completed');
      assert.equal(built.acceptance, 'passed');
      assert.equal(built.error, null);
      assert.deepEqual(built.cleanupErrors, []);
      const runId = String(built.runId);
      const status = failure === 'storage' ? 'none' : 'failed';
      if (status === 'failed') await waitForRetroArtifact(f, runId, 'failed');
      const shown = assertRetroViews(f, runId, status);
      if (status === 'failed')
        assert.match(String(object(shown.state).error), /后台启动失败/);
      assert.equal(f.run('show', runId).data.acceptance, 'passed');
      assert.equal(retroExecutors(f).length, 0);
      assert.equal(
        object((await retroReport(f, runId)).result).report,
        '手动补跑报告。',
      );
      assert.equal(retroExecutors(f).length, 1);
    });
  }
});

await test('build CLI 自动交接的迟到启动错误不覆盖手动补跑认领或正式报告', async (t) => {
  for (const beforeReport of [true, false]) {
    await t.test(beforeReport ? '新认领期间' : '正式报告之后', async (t) => {
      const f = setup(
        t,
        [
          { role: 'builder', output: builder('完成', '实现功能') },
          { role: 'reviewer', output: review() },
          {
            role: 'retro',
            waitForFile: 'retry-release',
            output: {
              summary: '补跑',
              report: '保留手动补跑报告。',
              findings: [],
            },
          },
        ],
        0,
        true,
      );
      const pause = join(f.root, 'late-startup-error');
      const built = await backgroundCli(f, t, ['build', '实施任务'], {
        SOFA_FIXTURE_BACKGROUND_MISSING: '1',
        SOFA_FIXTURE_BACKGROUND_STARTUP_ERROR: pause,
      }).result();
      const runId = String(built.runId);
      await backgroundReady(() => existsSync(`${pause}.ready`));
      const old = assertRetroViews(f, runId, 'interrupted');
      const requested = f.run('retro', runId);
      assert.equal(requested.code, 0, requested.stderr);
      assert.notEqual(
        object(requested.data.state).claimId,
        object(old.state).claimId,
      );
      await backgroundReady(() => retroExecutors(f).length === 1);
      if (beforeReport) {
        writeFileSync(`${pause}.release`, '继续');
        await backgroundReady(() => existsSync(`${pause}.done`));
        assert.equal(
          object(assertRetroViews(f, runId, 'running').state).claimId,
          object(requested.data.state).claimId,
        );
      }
      writeFileSync(join(f.checkout, 'retry-release'), '继续');
      const report = await retroReport(f, runId);
      if (!beforeReport) {
        writeFileSync(`${pause}.release`, '继续');
        await backgroundReady(() => existsSync(`${pause}.done`));
      }
      assert.deepEqual(
        object(assertRetroViews(f, runId, 'reported').report),
        report,
      );
      assert.equal(object(report.result).report, '保留手动补跑报告。');
      assert.equal(f.run('show', runId).data.acceptance, 'passed');
      assert.equal(retroExecutors(f).length, 1);
    });
  }
});

await test('build CLI 验收已落盘但收尾失败不交接，resume 成功后按原 runId 自动复盘', async (t) => {
  for (const failure of ['database', 'lock', 'completion']) {
    for (const passed of [true, false]) {
      await t.test(`${failure}/${passed ? '通过' : '耗尽'}`, async (t) => {
        const f = setup(
          t,
          [
            { role: 'builder', output: builder('完成', '实现功能') },
            { role: 'reviewer', output: review(passed) },
            {
              role: 'retro',
              output: {
                summary: '恢复后复盘',
                report: '收尾恢复成功。',
                findings: [],
              },
            },
          ],
          0,
          true,
        );
        Object.assign(f.env, {
          NODE_OPTIONS: `${backgroundControl} --import=${resolve('scripts/fixtures/cleanup-failure.ts')}`,
          SOFA_FIXTURE_CLEANUP_FAILURE: failure,
        });
        const built = f.run('build', '实施任务');
        assert.equal(built.code, 1, built.stderr);
        assert.equal(built.data.status, 'interrupted');
        assert.equal(built.data.acceptance, passed ? 'passed' : 'failed');
        const runId = String(built.data.runId);
        assertRetroViews(f, runId, 'none');
        assert.equal(retroExecutors(f).length, 0);
        Object.assign(f.env, { SOFA_FIXTURE_CLEANUP_FAILURE: '' });
        const resumed = f.run('resume', runId);
        assert.equal(resumed.code, passed ? 0 : 1, resumed.stderr);
        assert.equal(resumed.data.runId, runId);
        assert.equal(resumed.data.status, 'completed');
        assert.equal(resumed.data.acceptance, passed ? 'passed' : 'failed');
        assert.notEqual(f.run('show', runId, '--retro').data.status, 'none');
        await waitForRetroArtifact(f, runId, 'reported');
        assertRetroViews(f, runId, 'reported');
        assert.equal(retroExecutors(f).length, 1);
      });
    }
  }
});

await test('build CLI 阶段技术中断不交接，resume 成功后自动复盘；非 build 工作流不自动复盘', async (t) => {
  const f = setup(
    t,
    [
      { role: 'builder', fail: true },
      { role: 'builder', output: builder('恢复实现', '实现功能') },
      { role: 'reviewer', output: review() },
      {
        role: 'retro',
        output: {
          summary: '恢复后复盘',
          report: '包含中断前后尝试。',
          findings: [],
        },
      },
      { role: 'planner', output: { summary: '规划', issue } },
    ],
    0,
    true,
  );
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 1, built.stderr);
  assert.equal(built.data.status, 'interrupted');
  const runId = String(built.data.runId);
  assertRetroViews(f, runId, 'none');
  assert.equal(retroExecutors(f).length, 0);
  const resumed = f.run('resume', runId);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(resumed.data.runId, runId);
  await waitForRetroArtifact(f, runId, 'reported');
  assertRetroViews(f, runId, 'reported');
  const other = f.run('plan', '规划任务');
  assert.equal(other.code, 0, other.stderr);
  assertRetroViews(f, String(other.data.runId), 'none');
  assert.equal(retroExecutors(f).length, 1);
});
