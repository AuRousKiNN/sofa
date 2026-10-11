import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { sql } from 'drizzle-orm';
import { createChecks, listCheckRecords } from '../src/modules/checks/index.js';
import { validateQualityConfiguration } from '../src/modules/configuration/index.js';
import { listResourceOccupancies } from '../src/modules/coordination/index.js';
import { listProcessRecords } from '../src/modules/processes/index.js';
import type { ProcessScope } from '../src/modules/processes/index.js';
import { createProjects } from '../src/modules/projects/index.js';
import {
  executeRun,
  getRun,
  getRunDetails,
  listRunPhases,
  listRunChecks,
  listRunDiagnostics,
} from '../src/modules/runs/index.js';
import type {
  ExecuteRunOptions,
  RunExecutionResult,
} from '../src/modules/runs/index.js';
import { createWorkspaces } from '../src/modules/workspaces/index.js';
import { projectEnvironment } from './project-support.js';

const info = `{ name: 'quality', kind: 'code', owner: 'host', description: '执行项目登记的质量检查并记录真实结果' }`;
const workflow = `const result = await ctx.phase(${info}, async phase => { const result = await phase.checks(); phase.log(result); if (!result.passed) throw new Error('质量检查未通过'); return result; }); return ctx.finish();`;
async function environment(t: TestContext, code = workflow) {
  const env = projectEnvironment(t);
  const project = await env.projects.initialize(env.main);
  writeFileSync(join(env.directory, 'package.json'), '{"type":"module"}');
  const workflowPath = join(project.workflowsPath, 'check.ts');
  writeFileSync(
    workflowPath,
    `export default async function run(ctx) { ${code} }`,
  );
  await env.projects.withConfiguration(env.main, (configuration) => {
    configuration.set('project', 'quality.checks.test.argv', [
      process.execPath,
      '-e',
      "console.log('检查位置:' + process.cwd()); console.error('真实错误流'); require('node:fs').writeFileSync('检查产生的文件', '保留现场');",
    ]);
    configuration.set('project', 'quality.not_applicable', {
      lint: '本测试项目无规则',
      typecheck: '本测试项目无类型',
      build: '本测试项目无产物',
    });
  });
  const dependencies = {
    database: env.database,
    dataRoot: join(env.directory, 'data'),
    globalWorkflowsDirectory: join(env.directory, 'global-workflows'),
    createServices(scope: ProcessScope) {
      const workspaces = createWorkspaces({ processes: scope });
      return {
        workspaces,
        projects: createProjects({ globalDatabase: env.database, workspaces }),
        checks: createChecks({
          database: env.database,
          processes: scope,
          validateConfiguration: validateQualityConfiguration,
        }),
      };
    },
  };
  const run = (
    args: readonly string[] = [],
    overrides: Partial<ExecuteRunOptions> = {},
  ) =>
    executeRun(
      {
        startupDirectory: env.main,
        workflow: 'project:check',
        args: ['--run-id', '关联运行', ...args],
        ...overrides,
      },
      dependencies,
    );
  return { ...env, project, workflowPath, run };
}
function executed(result: RunExecutionResult) {
  assert.equal(result.status, 'executed');
  if (result.status !== 'executed') throw new Error('预期已执行');
  return result;
}

await test('3.2 公开阶段能力执行实际新工作树检查，纯结果与机器事实自动精确关联', async (t) => {
  const env = await environment(t);
  const result = executed(
    await env.run([
      '--new-worktree',
      '--branch',
      '检查分支',
      '--worktree-dir',
      '../检查工作树',
    ]),
  );
  assert.equal(result.outcome.status, 'success');
  assert.equal(result.finish?.status, 'finished');
  assert.equal(result.closure?.childrenExited, true);
  assert.deepEqual(result.cleanupErrors, []);
  const phases = listRunPhases(
    env.database,
    result.runId,
    result.hostProcessId,
  );
  const links = listRunChecks(env.database, result.runId, result.hostProcessId);
  assert.equal(links.length, 1);
  const link = links[0];
  assert.ok(link);
  assert.equal(link.phaseId, phases[0]?.id);
  assert.equal(link.hostProcessId, result.hostProcessId);
  assert.equal(link.checkId, link.check.id);
  assert.equal(link.check.status, 'passed');
  const workspace = join(env.directory, '检查工作树');
  assert.equal(link.check.cwd, workspace);
  assert.equal(
    readFileSync(link.check.stdoutPath, 'utf8'),
    '检查位置:' + workspace + '\n',
  );
  assert.equal(readFileSync(link.check.stderrPath, 'utf8'), '真实错误流\n');
  assert.equal(
    readFileSync(join(workspace, '检查产生的文件'), 'utf8'),
    '保留现场',
  );
  const business = phases[0]?.result;
  assert.ok(
    business && typeof business === 'object' && !Array.isArray(business),
  );
  assert.equal(Object.hasOwn(business, 'ref'), false);
  assert.equal(Object.hasOwn(business, 'output'), false);
  assert.equal(Object.hasOwn(business, 'checkId'), false);
  assert.equal(
    listProcessRecords(env.database, result.runId).filter((row) =>
      row.kind.startsWith('quality:'),
    ).length,
    1,
  );
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('3.2 未通过检查由工作流分流为阶段失败，同 ID 下历史与本次事实分别保留', async (t) => {
  const env = await environment(t);
  await env.projects.withConfiguration(env.main, (configuration) =>
    configuration.set('project', 'quality.checks.test.argv', [
      process.execPath,
      '-e',
      "console.log('前次失败'); process.exit(11)",
    ]),
  );
  const first = executed(await env.run());
  assert.equal(first.outcome.status, 'fail');
  const previous = listRunChecks(
    env.database,
    first.runId,
    first.hostProcessId,
  );
  assert.equal(previous[0]?.check.status, 'failed');
  assert.equal(previous[0]?.check.exitCode, 11);
  assert.equal(listRunPhases(env.database, first.runId)[0]?.status, 'fail');
  await env.projects.withConfiguration(env.main, (configuration) =>
    configuration.set('project', 'quality.checks.test.argv', [
      process.execPath,
      '-e',
      "console.log('后次通过')",
    ]),
  );
  const second = executed(await env.run([], { mode: 'reuse' }));
  assert.equal(second.outcome.status, 'success');
  assert.deepEqual(
    listRunChecks(env.database, first.runId, first.hostProcessId),
    previous,
  );
  const current = listRunChecks(
    env.database,
    second.runId,
    second.hostProcessId,
  );
  assert.equal(current[0]?.check.status, 'passed');
  assert.notEqual(current[0]?.check.stdoutPath, previous[0]?.check.stdoutPath);
  assert.equal(listRunChecks(env.database, first.runId).length, 2);
  assert.equal(getRun(env.database, second.runId)?.status, 'success');
});

await test('3.2 只读工作流与旧阶段检查能力均被宿主拒绝，即使捕获异常也不能成功', async (t) => {
  for (const readonly of [true, false])
    await t.test(readonly ? '只读' : '旧阶段', async (t) => {
      const code = readonly
        ? `try { await ctx.phase(${info}, async phase => phase.checks()); } catch {} return ctx.finish();`
        : `let previous; await ctx.phase(${info}, async phase => { previous = phase; }); try { await previous.checks(); } catch {} return ctx.finish();`;
      const env = await environment(t, code);
      if (readonly)
        writeFileSync(
          env.workflowPath,
          readFileSync(env.workflowPath, 'utf8') +
            '\nexport function workspaceAccess() { return "read"; }',
        );
      const result = executed(await env.run());
      assert.equal(result.outcome.status, 'fail');
      assert.equal(listRunChecks(env.database, result.runId).length, 0);
      assert.equal(
        listProcessRecords(env.database, result.runId).filter((row) =>
          row.kind.startsWith('quality:'),
        ).length,
        0,
      );
    });
});

await test('3.2 检查登记与阶段关联共同回滚，结果保存失败仍可追溯且保留独立诊断', async (t) => {
  for (const table of ['run_checks', 'quality_checks'])
    await t.test(table, async (t) => {
      const env = await environment(t);
      const trigger =
        table === 'run_checks'
          ? sql`CREATE TRIGGER fail_check BEFORE INSERT ON run_checks BEGIN SELECT RAISE(ABORT, '阶段关联失败'); END`
          : sql`CREATE TRIGGER fail_check BEFORE UPDATE ON quality_checks BEGIN SELECT RAISE(ABORT, '检查事实保存失败'); END`;
      env.database.db.run(trigger);
      const result = executed(await env.run());
      assert.equal(result.outcome.status, 'fail');
      assert.equal(
        listRunPhases(env.database, result.runId)[0]?.status,
        'fail',
      );
      const records = listCheckRecords(env.database, result.runId);
      if (table === 'run_checks') {
        assert.deepEqual(records, []);
        assert.deepEqual(listRunChecks(env.database, result.runId), []);
        assert.equal(
          listProcessRecords(env.database, result.runId).filter((row) =>
            row.kind.startsWith('quality:'),
          ).length,
          0,
        );
      } else {
        assert.equal(records[0]?.status, 'running');
        assert.equal(records[0]?.logsComplete, false);
        assert.equal(listRunChecks(env.database, result.runId).length, 1);
        assert.match(
          readFileSync(records[0]?.stdoutPath ?? '', 'utf8'),
          /检查位置/,
        );
        assert.match(
          JSON.stringify(listRunDiagnostics(env.database, result.runId)),
          /检查事实保存失败/,
        );
      }
      assert.deepEqual(listResourceOccupancies(env.database), []);
    });
});

await test('3.2 后续结束事务失败不能改写已经成立的检查事实', async (t) => {
  const env = await environment(t);
  env.database.db.run(
    sql`CREATE TRIGGER fail_finish_check BEFORE INSERT ON run_events WHEN NEW.kind = 'finished' BEGIN SELECT RAISE(ABORT, '后续结束失败'); END`,
  );
  const result = executed(await env.run());
  assert.equal(result.finish, null);
  assert.equal(getRun(env.database, result.runId)?.status, 'running');
  assert.equal(listResourceOccupancies(env.database).length, 2);
  const record = listRunChecks(env.database, result.runId)[0]?.check;
  assert.equal(record?.status, 'passed');
  assert.equal(record?.logsComplete, true);
  assert.equal(record?.exitCode, 0);
  assert.ok(result.cleanupErrors.length > 0);
});

await test('3.2 运行中可查询检查关联，AbortSignal 传入检查并保存取消阶段及现场', async (t) => {
  const env = await environment(t);
  const marker = join(env.directory, '检查启动');
  await env.projects.withConfiguration(env.main, (configuration) =>
    configuration.set('project', 'quality.checks.test.argv', [
      process.execPath,
      '-e',
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'yes'); console.log('取消前日志'); setInterval(()=>{},1000);`,
    ]),
  );
  const controller = new AbortController();
  const running = env.run([], { signal: controller.signal });
  const deadline = setTimeout(
    () => controller.abort(new Error('测试时限')),
    10000,
  );
  try {
    while (!existsSync(marker) && !controller.signal.aborted)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(existsSync(marker));
    const before = listRunChecks(env.database, '关联运行')[0];
    assert.ok(before);
    assert.equal(before.check.status, 'running');
    assert.equal(before.check.logsComplete, false);
    assert.equal(
      listRunPhases(env.database, '关联运行')[0]?.id,
      before.phaseId,
    );
    controller.abort(new Error('检查期间取消'));
    const result = executed(await running);
    assert.equal(result.outcome.status, 'cancelled');
    assert.equal(result.closure?.childrenExited, true);
    const after = listRunChecks(env.database, result.runId)[0]?.check;
    assert.equal(after?.status, 'cancelled');
    assert.equal(after?.signal, 'SIGTERM');
    assert.equal(readFileSync(after?.stdoutPath ?? '', 'utf8'), '取消前日志\n');
    assert.equal(
      listRunPhases(env.database, result.runId)[0]?.status,
      'cancelled',
    );
    assert.deepEqual(listResourceOccupancies(env.database), []);
  } finally {
    clearTimeout(deadline);
    controller.abort();
    await running;
  }
});

await test('3.2 未等待检查 Promise 被阶段拥有、取消并收尾，不允许静默成功', async (t) => {
  const env = await environment(
    t,
    `await ctx.phase(${info}, async phase => { phase.checks(); return null; }); return ctx.finish();`,
  );
  const result = executed(await env.run());
  assert.equal(result.outcome.status, 'fail');
  assert.equal(result.closure?.childrenExited, true);
  assert.equal(listRunPhases(env.database, result.runId)[0]?.status, 'fail');
  assert.match(
    JSON.stringify(listRunDiagnostics(env.database, result.runId)),
    /未等待的检查/,
  );
  assert.ok(
    listRunChecks(env.database, result.runId).every(
      (link) => link.check.status !== 'running',
    ),
  );
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('3.2 非零检查仍返回正常业务结果，工作流可以保留结果并选择未接受完成', async (t) => {
  const env = await environment(
    t,
    `const result = await ctx.phase(${info}, phase => phase.checks()); return ctx.finish({ accepted: result.passed, reason: '检查未通过，供后续交付流程分流' });`,
  );
  await env.projects.withConfiguration(env.main, (configuration) =>
    configuration.set('project', 'quality.checks.test.argv', [
      process.execPath,
      '-e',
      'process.exit(3)',
    ]),
  );
  const result = executed(await env.run());
  assert.equal(result.outcome.status, 'fail');
  assert.equal(result.error, null);
  assert.equal(listRunPhases(env.database, result.runId)[0]?.status, 'success');
  assert.equal(listRunChecks(env.database, result.runId)[0]?.check.exitCode, 3);
});

await test('3.3 进展回调在事务外读取已保存事实，呈现异常沿既有失败收尾', async (t) => {
  await t.test('已保存进展可以同步查询', async (t) => {
    const env = await environment(t);
    const kinds: string[] = [];
    const result = executed(
      await env.run([], {
        onProgress(progress) {
          assert.equal(env.database.inTransaction, false);
          kinds.push(progress.kind);
          const details = getRunDetails(env.database, '关联运行');
          assert.ok(details);
          if (progress.kind === 'phase')
            assert.ok(
              details.phases.some(
                (phase) =>
                  phase.id === progress.phase.id &&
                  phase.status === progress.phase.status,
              ),
            );
          if (progress.kind === 'check')
            assert.ok(
              details.checks.some(
                (link) =>
                  link.checkId === progress.check.id &&
                  link.check.status === progress.check.status,
              ),
            );
        },
      }),
    );
    assert.equal(result.outcome.status, 'success');
    assert.equal(result.finish?.status, 'finished');
    assert.ok(kinds.includes('started'));
    assert.equal(kinds.filter((kind) => kind === 'phase').length, 2);
    assert.equal(kinds.filter((kind) => kind === 'check').length, 2);
    assert.deepEqual(listResourceOccupancies(env.database), []);
  });
  await t.test('呈现失败不启动检查命令并保留独立证据错误', async (t) => {
    const env = await environment(t);
    const result = executed(
      await env.run([], {
        onProgress(progress) {
          assert.equal(env.database.inTransaction, false);
          if (progress.kind === 'check' && progress.check.status === 'running')
            throw new Error('终端呈现测试失败');
        },
      }),
    );
    assert.equal(result.outcome.status, 'fail');
    assert.equal(result.finish?.status, 'finished');
    assert.equal(result.closure?.childrenExited, true);
    assert.match(
      JSON.stringify(listRunDiagnostics(env.database, result.runId)),
      /终端呈现测试失败/,
    );
    assert.equal(
      listRunChecks(env.database, result.runId)[0]?.check.status,
      'evidence-failed',
    );
    assert.equal(
      listProcessRecords(env.database, result.runId).some(
        (record) => record.kind === 'quality:test',
      ),
      false,
    );
    assert.deepEqual(listResourceOccupancies(env.database), []);
  });
});
