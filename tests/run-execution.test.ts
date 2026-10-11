import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { sql } from 'drizzle-orm';
import { listResourceOccupancies } from '../src/modules/coordination/index.js';
import { createChecks } from '../src/modules/checks/index.js';
import { validateQualityConfiguration } from '../src/modules/configuration/index.js';
import { createProjects } from '../src/modules/projects/index.js';
import { listProcessRecords } from '../src/modules/processes/index.js';
import type { ProcessScope } from '../src/modules/processes/index.js';
import {
  executeRun,
  finishRun,
  getRun,
  getRunContext,
  listRunEvents,
  listRunPhases,
  listRunLogs,
  listRunWorkspaceCommands,
  listRunDiagnostics,
} from '../src/modules/runs/index.js';
import type {
  ExecuteRunOptions,
  RunExecutionResult,
} from '../src/modules/runs/index.js';
import { createWorkspaces } from '../src/modules/workspaces/index.js';
import type { Workspaces } from '../src/modules/workspaces/index.js';
import { git, projectEnvironment } from './project-support.js';

const info = `{ name: 'request', kind: 'engineer', owner: 'user', description: '记录工程师请求，为后续业务步骤提供输入' }`;
const normal = `await ctx.phase(${info}, async phase => { phase.log({ input: input.positionals }); return { recorded: true }; });`;
async function environment(
  t: TestContext,
  code: string,
  transform?: (workspaces: Workspaces) => Workspaces,
) {
  const env = projectEnvironment(t);
  const project = await env.projects.initialize(env.main);
  writeFileSync(join(env.directory, 'package.json'), '{"type":"module"}');
  const workflowPath = join(project.workflowsPath, 'minimal.ts');
  writeFileSync(
    workflowPath,
    `export default async function run(ctx, input) { ${code} }`,
  );
  const dataRoot = join(env.directory, 'data');
  const dependencies = {
    database: env.database,
    dataRoot,
    globalWorkflowsDirectory: join(env.directory, 'global-workflows'),
    createServices(scope: ProcessScope) {
      const actual = createWorkspaces({ processes: scope });
      const workspaces = transform ? transform(actual) : actual;
      return {
        checks: createChecks({
          database: env.database,
          processes: scope,
          validateConfiguration: validateQualityConfiguration,
        }),
        workspaces,
        projects: createProjects({ globalDatabase: env.database, workspaces }),
      };
    },
  };
  function run(
    args: readonly string[] = [],
    overrides: Partial<ExecuteRunOptions> = {},
  ) {
    return executeRun(
      {
        startupDirectory: env.main,
        workflow: 'project:minimal',
        args: ['--run-id', '运行一', ...args],
        requireQuality: false,
        ...overrides,
      },
      dependencies,
    );
  }
  return { ...env, project, workflowPath, dataRoot, dependencies, run };
}
function executed(result: RunExecutionResult) {
  assert.equal(result.status, 'executed');
  if (result.status !== 'executed') throw new Error('预期已准入执行');
  return result;
}
function ended(result: RunExecutionResult, status: string) {
  const run = executed(result);
  assert.equal(run.outcome.status, status);
  assert.equal(run.finish?.status, 'finished');
  assert.equal(run.closure?.childrenExited, true);
  assert.deepEqual(run.cleanupErrors, []);
  return run;
}

await test('3.1 最小工作流通过真实环境完成阶段、日志、快照和统一结束事务', async (t) => {
  const env = await environment(t, `${normal} return ctx.finish();`);
  const result = ended(await env.run(['原始请求']), 'success');
  assert.equal(result.error, null);
  assert.equal(getRun(env.database, result.runId)?.status, 'success');
  const phases = listRunPhases(env.database, result.runId);
  assert.equal(phases.length, 1);
  assert.equal(phases[0]?.status, 'success');
  assert.deepEqual(phases[0]?.result, { recorded: true });
  assert.equal(phases[0]?.hostProcessId, result.hostProcessId);
  const logs = listRunLogs(env.database, result.runId);
  assert.equal(logs[0]?.phaseId, phases[0]?.id);
  assert.deepEqual(logs[0]?.payload, { input: ['原始请求'] });
  assert.match(readFileSync(logs[0]?.path ?? '', 'utf8'), /原始请求/);
  const snapshot = getRunContext(env.database, result.hostProcessId)?.snapshot;
  assert.equal(snapshot?.startupDirectory, env.main);
  assert.equal(snapshot?.mainWorkspacePath, env.main);
  assert.equal(snapshot?.installationPath, env.project.installationPath);
  assert.equal(snapshot?.workspacePath, env.main);
  assert.equal(snapshot?.workflowPath, env.workflowPath);
  assert.deepEqual(snapshot?.input, { positionals: ['原始请求'], options: {} });
  assert.ok(snapshot?.dataPath.startsWith(env.dataRoot));
  assert.ok(listRunWorkspaceCommands(env.database, result.runId).length > 0);
  assert.ok(
    listProcessRecords(env.database, result.runId).every(
      (row) =>
        row.kind === 'host' || row.hostProcessId === result.hostProcessId,
    ),
  );
  assert.deepEqual(
    listRunEvents(env.database, result.runId).map((event) => event.status),
    ['running', 'success'],
  );
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('3.1 来源、配置或原子启动拒绝不创建运行目录和新工作树，保留既有结果', async (t) => {
  const env = await environment(t, `${normal} return ctx.finish();`);
  await assert.rejects(
    env.run([], { workflow: 'project:missing' }),
    /not-found/,
  );
  await assert.rejects(env.run([], { requireQuality: true }), /配置/);
  assert.equal(getRun(env.database, '运行一'), undefined);
  assert.equal(existsSync(env.dataRoot), false);
  env.database.db.run(
    sql`CREATE TRIGGER reject_context BEFORE INSERT ON run_contexts BEGIN SELECT RAISE(ABORT, '拒绝启动快照'); END`,
  );
  await assert.rejects(
    env.run([
      '--new-worktree',
      '--branch',
      'blocked',
      '--worktree-dir',
      '../blocked',
    ]),
    (error: unknown) => {
      assert.ok(error instanceof Error && error.cause instanceof Error);
      return /拒绝启动快照/.test(error.cause.message);
    },
  );
  assert.equal(getRun(env.database, '运行一'), undefined);
  assert.deepEqual(listRunEvents(env.database, '运行一'), []);
  assert.deepEqual(listResourceOccupancies(env.database), []);
  assert.equal(existsSync(join(env.directory, 'blocked')), false);
  assert.equal(git(env.main, 'branch', '--list', 'blocked'), '');
  env.database.db.run(sql`DROP TRIGGER reject_context`);
  const first = ended(await env.run(), 'success');
  const before = {
    run: getRun(env.database, first.runId),
    phases: listRunPhases(env.database, first.runId),
    events: listRunEvents(env.database, first.runId),
  };
  const refusal = await env.run([
    '--new-worktree',
    '--branch',
    'unused',
    '--worktree-dir',
    '../unused',
  ]);
  assert.equal(refusal.status, 'not-started');
  assert.deepEqual(
    {
      run: getRun(env.database, first.runId),
      phases: listRunPhases(env.database, first.runId),
      events: listRunEvents(env.database, first.runId),
    },
    before,
  );
  assert.equal(existsSync(join(env.directory, 'unused')), false);
  assert.equal(git(env.main, 'branch', '--list', 'unused'), '');
});

await test('3.1 实际创建及准备均在准入后；准备非零保留工作树、分支、日志与失败位置', async (t) => {
  let beforeMaterialize: () => void = () => {};
  const env = await environment(
    t,
    `${normal} return ctx.finish();`,
    (actual) => ({
      ...actual,
      materialize(plan, options) {
        beforeMaterialize();
        return actual.materialize(plan, options);
      },
    }),
  );
  const target = join(env.directory, '执行树');
  beforeMaterialize = () => {
    assert.equal(getRun(env.database, '运行一')?.status, 'running');
    assert.equal(listResourceOccupancies(env.database).length, 2);
    assert.equal(existsSync(target), false);
  };
  await env.projects.withConfiguration(env.main, (configuration) =>
    configuration.set('project', 'workspace.prepare', [
      [
        process.execPath,
        '-e',
        "require('node:fs').writeFileSync('保留改动.txt', '业务现场'); console.log('准备输出'); console.error('准备失败'); process.exit(9)",
      ],
    ]),
  );
  ended(
    await env.run([
      '--new-worktree',
      '--branch',
      '准备分支',
      '--worktree-dir',
      '../执行树',
    ]),
    'fail',
  );
  assert.equal(existsSync(target), true);
  assert.equal(readFileSync(join(target, '保留改动.txt'), 'utf8'), '业务现场');
  assert.match(git(env.main, 'branch', '--list', '准备分支'), /准备分支/);
  assert.deepEqual(listRunPhases(env.database, '运行一'), []);
  const diagnostics = listRunDiagnostics(env.database, '运行一');
  assert.equal(diagnostics[0]?.location, 'prepare');
  const commands = listRunWorkspaceCommands(env.database, '运行一');
  const failed = commands.at(-1);
  assert.ok(failed);
  assert.match(JSON.stringify(failed.details), /"exitCode":9/);
  assert.equal(readFileSync(failed.stdoutPath, 'utf8'), '准备输出\n');
  assert.equal(readFileSync(failed.stderrPath, 'utf8'), '准备失败\n');
  assert.equal(getRun(env.database, '运行一')?.workspacePath, target);
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('3.1 准入后的创建竞争失败留下历史和路径，不调用业务阶段', async (t) => {
  let collide: (path: string) => void = () => {};
  const env = await environment(
    t,
    `${normal} return ctx.finish();`,
    (actual) => ({
      ...actual,
      materialize(plan, options) {
        collide(plan.workspacePath);
        return actual.materialize(plan, options);
      },
    }),
  );
  collide = (path) => {
    assert.equal(getRun(env.database, '运行一')?.status, 'running');
    mkdirSync(path);
    writeFileSync(join(path, '现有文件'), '保留');
  };
  const result = ended(
    await env.run([
      '--new-worktree',
      '--branch',
      '创建冲突',
      '--worktree-dir',
      '../创建树',
    ]),
    'fail',
  );
  assert.equal(
    listRunDiagnostics(env.database, result.runId)[0]?.location,
    'create',
  );
  assert.ok(listRunWorkspaceCommands(env.database, result.runId).length > 0);
  assert.deepEqual(listRunPhases(env.database, result.runId), []);
  assert.equal(
    readFileSync(join(env.directory, '创建树', '现有文件'), 'utf8'),
    '保留',
  );
});

await test('3.1 阶段内外异常、捕获失败和各种 finish 误用都保存失败并释放占用', async (t) => {
  const cases = [
    ['空值异常', `await ctx.phase(${info}, async () => { throw ''; });`],
    [
      '无效 finish 被捕获',
      `${normal} try { await ctx.finish({accepted: 'yes'}); } catch {} return ctx.finish();`,
    ],
    [
      '重复 finish 未等待',
      `${normal} await ctx.finish(); ctx.finish(); return 0;`,
    ],

    [
      '阶段内',
      `await ctx.phase(${info}, async () => { throw new Error('阶段原错'); });`,
    ],
    ['阶段外', `${normal} throw new Error('入口原错');`],
    [
      '捕获阶段失败',
      `try { await ctx.phase(${info}, async () => { throw new Error('被捕获的原错'); }); } catch {} return ctx.finish();`,
    ],
    ['无阶段', 'return ctx.finish();'],
    ['漏调', `${normal} return 0;`],
    [
      '重复',
      `${normal} await ctx.finish(); try { await ctx.finish(); } catch {} return 0;`,
    ],
    [
      '之后写日志',
      `${normal} await ctx.finish(); try { ctx.log({ late: true }); } catch {} return 0;`,
    ],
    [
      '之后开阶段',
      `${normal} await ctx.finish(); try { await ctx.phase(${info}, async () => null); } catch {} return 0;`,
    ],
    [
      '阶段内 finish',
      `await ctx.phase(${info}, async () => { await ctx.finish(); }); return 0;`,
    ],
    ['返回码不符', `${normal} await ctx.finish(); return 1;`],
    [
      '业务不接受',
      `${normal} return ctx.finish({ accepted: false, reason: '业务条件不满足' });`,
    ],
    [
      '职责无效',
      `try { await ctx.phase({name:'empty', kind:'code', owner:'host', description:'empty'}, async()=>null); } catch {} return ctx.finish();`,
    ],
    [
      '旧阶段能力',
      `let old; await ctx.phase(${info}, async phase => { old = phase; }); try { old.log({ late: true }); } catch {} return ctx.finish();`,
    ],
    [
      '不可保存结果',
      `await ctx.phase(${info}, async () => ({ lost: undefined })); return ctx.finish();`,
    ],
  ];
  for (const [name, code] of cases)
    await t.test(name ?? '', async (t) => {
      assert.ok(code);
      const env = await environment(t, code);
      const result = ended(await env.run(), 'fail');
      assert.equal(getRun(env.database, result.runId)?.status, 'fail');
      assert.deepEqual(listResourceOccupancies(env.database), []);
      if (name === '阶段内') {
        assert.equal(
          listRunPhases(env.database, result.runId)[0]?.status,
          'fail',
        );
        assert.match(
          JSON.stringify(listRunPhases(env.database, result.runId)[0]?.error),
          /阶段原错/,
        );
        assert.ok(result.error instanceof Error);
        assert.equal(result.error.message, '阶段原错');
      }
    });
});

await test('3.1 同 ID 复用只判断本次阶段，序号延续，陈旧 ctx 不能影响后次事实', async (t) => {
  const code = `if (lastContext) { let closed = false; try { lastContext.log({ stale: true }); } catch { closed = true; } if (!closed) throw new Error('陈旧上下文仍可执行'); } lastContext = ctx;
    if (input.positionals[0] === 'fail') { await ctx.phase(${info}, async () => { throw new Error('前次失败'); }); }
    ${normal} return ctx.finish();`;
  const env = await environment(t, code);
  writeFileSync(
    env.workflowPath,
    readFileSync(env.workflowPath, 'utf8') + '\nlet lastContext;',
  );
  const first = ended(await env.run(['fail']), 'fail');
  const prior = listRunPhases(env.database, first.runId);
  const second = ended(await env.run(['next'], { mode: 'reuse' }), 'success');
  assert.notEqual(first.hostProcessId, second.hostProcessId);
  const phases = listRunPhases(env.database, first.runId);
  assert.deepEqual(
    phases.map((phase) => [phase.sequence, phase.status]),
    [
      [1, 'fail'],
      [2, 'success'],
    ],
  );
  assert.deepEqual(phases.slice(0, 1), prior);
  assert.equal(
    listRunPhases(env.database, second.runId, second.hostProcessId).length,
    1,
  );
  assert.ok(getRunContext(env.database, first.hostProcessId));
  assert.ok(getRunContext(env.database, second.hostProcessId));
  assert.equal(
    getRunContext(env.database, first.hostProcessId)?.snapshot.dataPath,
    getRunContext(env.database, second.hostProcessId)?.snapshot.dataPath,
  );
  const duplicate = await env.run([], { mode: 'create' });
  assert.equal(duplicate.status, 'not-started');
  assert.equal(getRun(env.database, '运行一')?.status, 'success');
});

await test('3.1 --cwd 的路径和只读访问固定，本次参数不回写且配置修改不影响执行快照', async (t) => {
  let change: () => void = () => {};
  const env = await environment(
    t,
    `${normal} ctx.log({ model: ctx.configuration.defaults.model, frozen: Object.isFrozen(ctx.configuration.defaults), paths: [ctx.startupDirectory, ctx.workspacePath] }); return ctx.finish();`,
    (actual) => ({
      ...actual,
      materialize(plan, options) {
        change();
        return actual.materialize(plan, options);
      },
    }),
  );
  // 访问声明在加载源码时固定。
  writeFileSync(
    env.workflowPath,
    readFileSync(env.workflowPath, 'utf8') +
      '\nexport function workspaceAccess() { return "read"; }',
  );
  const linked = join(env.directory, 'linked');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  change = () => {
    env.database.db.run(
      sql`UPDATE configuration SET value = '"配置已变化"' WHERE key = 'defaults.model'`,
    );
  };
  const result = ended(
    await env.run(['--cwd', linked], {
      startupDirectory: join(env.main, 'nested'),
      configurationParameters: { defaults: { model: '本次模型' } },
    }),
    'success',
  );
  const log = listRunLogs(env.database, result.runId).at(-1);
  assert.deepEqual(log?.payload, {
    model: '本次模型',
    frozen: true,
    paths: [join(env.main, 'nested'), linked],
  });
  const saved = getRunContext(env.database, result.hostProcessId)?.snapshot;
  assert.equal(saved?.workspaceAccess, 'read');
  assert.match(JSON.stringify(saved?.configuration), /本次模型/);
  await env.projects.withConfiguration(env.main, (configuration) =>
    assert.deepEqual(configuration.get('defaults.model').values, {
      defaults: { model: '配置已变化' },
    }),
  );
});

await test('3.1 原始失败与阶段保存/日志/结束事务收尾失败分别保留', async (t) => {
  const env = await environment(
    t,
    `await ctx.phase(${info}, async () => { throw new Error('原始业务错误'); });`,
  );
  env.database.db.run(
    sql`CREATE TRIGGER fail_phase_end BEFORE UPDATE ON run_phases BEGIN SELECT RAISE(ABORT, '阶段保存失败'); END`,
  );
  env.database.db.run(
    sql`CREATE TRIGGER fail_finish BEFORE INSERT ON run_events WHEN NEW.kind = 'finished' BEGIN SELECT RAISE(ABORT, '结束事务失败'); END`,
  );
  const result = executed(await env.run());
  assert.ok(result.error instanceof Error);
  assert.equal(result.error.message, '原始业务错误');
  assert.ok(result.cleanupErrors.length >= 2);
  assert.equal(result.finish, null);
  assert.equal(result.closure?.childrenExited, true);
  assert.equal(getRun(env.database, result.runId)?.status, 'running');
  assert.equal(listResourceOccupancies(env.database).length, 2);
  assert.deepEqual(
    listRunEvents(env.database, result.runId).map((event) => event.kind),
    ['started'],
  );
  assert.ok(
    listRunDiagnostics(env.database, result.runId).some(
      (row) =>
        row.kind === 'failure' &&
        JSON.stringify(row.error).includes('原始业务错误'),
    ),
  );
  assert.ok(
    listRunDiagnostics(env.database, result.runId).some(
      (row) =>
        row.kind === 'cleanup' &&
        JSON.stringify(row.error).includes('阶段保存失败'),
    ),
  );
});

await test('3.1 AbortSignal 传播到真实准备进程，取消后保留现场并统一关闭', async (t) => {
  const env = await environment(t, `${normal} return ctx.finish();`);
  const marker = join(env.directory, '准备已启动');
  await env.projects.withConfiguration(env.main, (configuration) =>
    configuration.set('project', 'workspace.prepare', [
      [
        process.execPath,
        '-e',
        `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started'); setInterval(()=>{}, 1000);`,
      ],
    ]),
  );
  const controller = new AbortController();
  const running = env.run(
    ['--new-worktree', '--branch', '取消分支', '--worktree-dir', '../取消树'],
    { signal: controller.signal },
  );
  const timeout = setTimeout(
    () => controller.abort(new Error('准备超时')),
    5000,
  );
  try {
    while (!existsSync(marker) && !controller.signal.aborted)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(existsSync(marker), true);
    controller.abort(new Error('测试请求取消'));
    const result = ended(await running, 'cancelled');
    assert.deepEqual(listRunPhases(env.database, result.runId), []);
    assert.equal(existsSync(join(env.directory, '取消树')), true);
    assert.ok(
      listRunWorkspaceCommands(env.database, result.runId).some((row) =>
        JSON.stringify(row.details).includes('aborted'),
      ),
    );
    assert.deepEqual(listResourceOccupancies(env.database), []);
  } finally {
    clearTimeout(timeout);
    await running;
  }
});

await test('3.1 阶段 Promise 即使未等待也被宿主拥有，不能在返回后静默成功', async (t) => {
  const env = await environment(
    t,
    `ctx.phase(${info}, async phase => { await new Promise(resolve => setTimeout(resolve, 20)); phase.log({ abandoned: true }); }); return 0;`,
  );
  const result = ended(await env.run(), 'fail');
  assert.match(
    JSON.stringify(listRunDiagnostics(env.database, result.runId)),
    /未等待的阶段/,
  );
  assert.ok(
    listRunPhases(env.database, result.runId).every(
      (phase) => phase.status !== 'running',
    ),
  );
});

await test('3.1 本机日志写入失败不能记成功或伪装已有证据', async (t) => {
  const env = await environment(
    t,
    `await ctx.phase(${info}, async phase => { const fs = await import('node:fs'); fs.rmSync(ctx.dataPath + '/logs', {recursive:true}); phase.log({ input: '不能保存' }); }); return ctx.finish();`,
  );
  const result = ended(await env.run(), 'fail');
  assert.equal(listRunPhases(env.database, result.runId)[0]?.status, 'fail');
  assert.deepEqual(listRunLogs(env.database, result.runId), []);
  assert.match(
    JSON.stringify(listRunDiagnostics(env.database, result.runId)),
    /ENOENT/,
  );
});

await test('3.1 新工作树准备成功后才执行阶段，传入计划起点、配置和现场路径', async (t) => {
  const env = await environment(
    t,
    `${normal} ctx.log({ workspace: ctx.workspacePath }); return ctx.finish();`,
  );
  await env.projects.withConfiguration(env.main, (configuration) =>
    configuration.set('project', 'workspace.prepare', [
      [
        process.execPath,
        '-e',
        "require('node:fs').writeFileSync('准备成功.txt', process.cwd()); console.log('准备成功');",
      ],
    ]),
  );
  const result = ended(
    await env.run([
      '--new-worktree',
      '--branch',
      '成功分支',
      '--worktree-dir',
      '../成功树',
    ]),
    'success',
  );
  const target = join(env.directory, '成功树');
  assert.equal(readFileSync(join(target, '准备成功.txt'), 'utf8'), target);
  assert.equal(getRun(env.database, result.runId)?.workspacePath, target);
  assert.deepEqual(listRunLogs(env.database, result.runId).at(-1)?.payload, {
    workspace: target,
  });
  assert.equal(
    git(target, 'rev-parse', 'HEAD'),
    git(env.main, 'rev-parse', 'HEAD'),
  );
  assert.ok(
    listRunWorkspaceCommands(env.database, result.runId).some((row) =>
      readFileSync(row.stdoutPath, 'utf8').includes('准备成功'),
    ),
  );
});

await test('3.1 工作树占用冲突拒绝新运行，跨工作树复用拒绝且保留原结果', async (t) => {
  let notify: () => void = () => {};
  const admitted = new Promise<void>((resolve) => {
    notify = resolve;
  });
  const env = await environment(
    t,
    `await ctx.phase(${info}, async () => { if(input.positionals[0] === 'wait') { await new Promise((resolve, reject) => { ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), {once: true}); }); } }); return ctx.finish();`,
    (actual) => ({
      ...actual,
      materialize(plan, options) {
        notify();
        return actual.materialize(plan, options);
      },
    }),
  );
  const controller = new AbortController();
  const active = env.run(['wait'], { signal: controller.signal });
  const deadline = setTimeout(
    () => controller.abort(new Error('竞争测试超时')),
    15_000,
  );
  try {
    await admitted;
    const before = getRun(env.database, '运行一');
    const conflict = await env.run([], { args: ['--run-id', '被拒绝'] });
    assert.equal(conflict.status, 'not-started');
    if (conflict.status === 'not-started')
      assert.equal(conflict.admission.status, 'conflict');
    assert.equal(getRun(env.database, '被拒绝'), undefined);
    assert.deepEqual(getRun(env.database, '运行一'), before);
    assert.equal(listResourceOccupancies(env.database).length, 2);
  } finally {
    controller.abort(new Error('竞争验证完成'));
    clearTimeout(deadline);
    await active;
  }
  assert.equal(getRun(env.database, '运行一')?.status, 'cancelled');
  const before = {
    run: getRun(env.database, '运行一'),
    events: listRunEvents(env.database, '运行一'),
  };
  const linked = join(env.directory, '另一个树');
  git(env.main, 'worktree', 'add', '-b', '另一个分支', linked);
  const rejected = await env.run(['--cwd', linked], { mode: 'reuse' });
  assert.equal(rejected.status, 'not-started');
  if (rejected.status === 'not-started')
    assert.deepEqual(rejected.admission, {
      status: 'rejected',
      reason: 'binding-mismatch',
    });
  assert.deepEqual(
    {
      run: getRun(env.database, '运行一'),
      events: listRunEvents(env.database, '运行一'),
    },
    before,
  );
});

await test('3.4 同 ID 后次执行不受前次取消源或陈旧结束事务影响', async (t) => {
  const env = await environment(
    t,
    `await ctx.phase(${info}, async phase => { if(input.positionals[0] === 'wait') { phase.log({waiting:true}); await new Promise((resolve,reject)=>ctx.signal.addEventListener('abort',()=>reject(ctx.signal.reason),{once:true})); } });return ctx.finish();`,
  );
  const oldCancellation = new AbortController(),
    oldEscalation = new AbortController();
  const first = ended(
    await env.run([], {
      signal: oldCancellation.signal,
      forceSignal: oldEscalation.signal,
    }),
    'success',
  );
  const previous = listRunPhases(env.database, '运行一');
  const host = listProcessRecords(env.database, '运行一').find(
    (record) => record.id === first.hostProcessId,
  );
  assert.ok(host);
  assert.ok(first.closure);
  const closure = first.closure;
  const current = new AbortController();
  let notified: () => void = () => {};
  const waiting = new Promise<void>((resolve) => {
    notified = resolve;
  });
  const active = env.run(['wait'], {
    mode: 'reuse',
    signal: current.signal,
    onProgress(progress) {
      if (progress.kind === 'log') notified();
    },
  });
  const timeout = setTimeout(
    () => current.abort(new Error('验收超时')),
    15_000,
  );
  try {
    await waiting;
    const before = getRun(env.database, '运行一'),
      occupied = listResourceOccupancies(env.database);
    oldCancellation.abort(new Error('前次晚到取消'));
    oldEscalation.abort(new Error('前次晚到升级'));
    assert.deepEqual(
      finishRun(env.database, {
        host,
        closure,
        outcome: { status: 'cancelled', reason: '陈旧收尾' },
      }),
      { status: 'retained', reason: 'ownership-mismatch' },
    );
    assert.deepEqual(getRun(env.database, '运行一'), before);
    assert.deepEqual(listResourceOccupancies(env.database), occupied);
    assert.equal(current.signal.aborted, false);
    assert.deepEqual(
      listRunPhases(env.database, '运行一').slice(0, 1),
      previous,
    );
    current.abort(new Error('本次取消'));
    ended(await active, 'cancelled');
    assert.deepEqual(listResourceOccupancies(env.database), []);
  } finally {
    clearTimeout(timeout);
    current.abort(new Error('验收收尾'));
    await active;
  }
});
