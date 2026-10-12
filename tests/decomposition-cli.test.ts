import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { taskIndex } from '../src/modules/storage/index.js';
import { git } from './project-support.js';
import { roleEnvironment, roleStep } from './roles-cli-support.js';
const spec = 'specs/search/spec.md',
  directory = 'specs/search/spec.tickets',
  setPath = directory + '/ticket-set.md';
const specText =
  '---\nrevision: 1\n---\n# 搜索\nREQ-1 查询；REQ-2 过滤。AC-1 返回匹配结果。\n';
const taskPath = (id: string) => `${directory}/tickets/${id}.md`;
function task(
  id: string,
  blocked: string[] = [],
  revision = 1,
  title = '查询',
) {
  return `---\nschema_version: 1\nid: ${id}\nrevision: ${revision}\nkind: behavior\nprofile: standard\nblocked_by: ${JSON.stringify(blocked)}\nrequirements: [REQ-1]\n---\n# ${title}\n\n实现搜索增量；AC-1 返回匹配结果，由实施方通过 CLI 集成用例验证。\n`;
}
function set(revision = 1) {
  return `---\nschema_version: 1\nrevision: ${revision}\nsource_spec: ${spec}\ntickets:\n  - ${taskPath('search_query')}\n  - ${taskPath('search_filter')}\n---\n# 搜索任务集合\n覆盖 REQ-1/REQ-2，集成验证组合搜索结果；共享文件需协调。\n`;
}
function step(
  setText = set(),
  query = task('search_query'),
  filter = task('search_filter', ['search_query']),
) {
  const role = roleStep('decomposer');
  return {
    ...role,
    output: {
      ...role.output,
      ticketSetPath: setPath,
      artifacts: [
        { path: '$report' },
        { path: setPath },
        { path: taskPath('search_query') },
        { path: taskPath('search_filter') },
      ],
    },
    mutate: [
      { path: '$workspace/' + setPath, text: setText },
      { path: '$workspace/' + taskPath('search_query'), text: query },
      { path: '$workspace/' + taskPath('search_filter'), text: filter },
    ],
  };
}
function prepare(t: Parameters<typeof roleEnvironment>[0]) {
  const env = roleEnvironment(t);
  mkdirSync(join(env.main, 'specs/search'));
  writeFileSync(join(env.main, spec), specText);
  return env;
}
function cached(env: ReturnType<typeof roleEnvironment>) {
  const db = env.database();
  try {
    return db.db.select().from(taskIndex).all();
  } finally {
    db.close();
  }
}
for (const source of ['global', 'project'])
  await test(`5.2 ${source} decompose 从 CLI 生成多个稳定任务和依赖、登记并查询，不实施或提交`, (t) => {
    const env = prepare(t),
      head = git(env.main, 'rev-parse', 'HEAD');
    env.ok(
      ['config', 'unset', '--project', 'quality.checks.test.argv'],
      env.main,
    );
    env.plan([step()]);
    const result = env.run('拆分', ['--spec', spec], source + ':decompose');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(env.main, spec), 'utf8'), specText);
    assert.equal(readFileSync(join(env.main, setPath), 'utf8'), set());
    const details = env.details('拆分');
    assert.equal(details.run.status, 'success');
    assert.deepEqual(
      details.agentCalls.map((record) => record.call.role),
      ['decomposer'],
    );
    assert.equal(details.checks.length, 0);
    assert.match(
      readFileSync(join(env.main, 'specs/search/README.md'), 'utf8'),
      /规划：unknown/,
    );
    assert.equal(details.decompositions[0]?.state, 'indexed');
    assert.equal(details.decompositions[0]?.ticketSetPath, setPath);
    assert.deepEqual(
      details.decompositions[0]?.tasks.map((task) => ({
        id: task.id,
        blockedBy: task.blockedBy,
      })),
      [
        { id: 'search_filter', blockedBy: ['search_query'] },
        { id: 'search_query', blockedBy: [] },
      ],
    );
    assert.match(
      readFileSync(join(env.main, 'specs/search/README.md'), 'utf8'),
      /search_filter.*前置任务：search_query/s,
    );
    assert.match(
      readFileSync(join(env.main, 'specs/README.md'), 'utf8'),
      /2 个任务.*尚未实施或验收/,
    );
    assert.match(
      cached(env)[0]?.contents ?? '',
      /"blockedBy":\["search_query"\]/,
    );
    assert.match(
      env.ok(['runs', 'show', '拆分']),
      /任务集合登记.*decomposer=success\/ready.*进度=indexed/,
    );
    assert.match(
      env.ok(['runs', 'show', '拆分']),
      /任务 search_filter.*前置任务=search_query/,
    );
    assert.match(env.ok(['runs', 'logs', '拆分']), /真实角色诊断/);
    const call = details.agentCalls[0]?.call;
    assert.ok(call);
    assert.ok(existsSync(join(call.directory, 'reports/decomposer.md')));
    assert.equal(existsSync(join(env.main, directory, 'decomposer.md')), false);
    assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
    assert.equal(git(env.main, 'diff', '--cached'), '');
    assert.equal(env.state().length, 1);
    assert.match(
      env.ok(['run', source + ':decompose', '--help'], env.main),
      /--spec/,
    );
    assert.deepEqual(env.occupancies(), []);
  });
await test('5.2 修订保持 ID、路径与未改变文件 revision，保留概览现状和已有观察；已登记 ID 不重跑', (t) => {
  const env = prepare(t);
  env.plan([step()]);
  assert.equal(env.run('首次', ['--spec', spec], 'global:decompose').status, 0);
  const overview = join(env.main, 'specs/search/README.md');
  writeFileSync(
    overview,
    readFileSync(overview, 'utf8')
      .replace('"observedAt": null', '"observedAt": "旧观察"')
      .replace(
        '尚未形成执行观察。请在实施或复核时整理已有能力和验证证据。',
        '保留现状正文',
      ),
  );
  env.plan([step(set(), task('search_query', [], 2, '带限制的查询'))]);
  const revised = env.run('修订任务', ['--spec', spec], 'project:decompose');
  assert.equal(revised.status, 0, revised.stderr);
  assert.equal(
    readFileSync(join(env.main, taskPath('search_filter')), 'utf8'),
    task('search_filter', ['search_query']),
  );
  assert.match(
    cached(env)[0]?.contents ?? '',
    /"id":"search_query"[^}]*"revision":2/,
  );
  assert.match(readFileSync(overview, 'utf8'), /旧观察.*保留现状正文/s);
  assert.equal(
    env.run('修订任务', ['--spec', spec], 'project:decompose').status,
    1,
  );
  assert.match(env.ok(['runs', 'show', '修订任务']), /已经登记任务集合/);
  assert.equal(env.state().length, 1);
  const revisedSpec = specText.replace('revision: 1', 'revision: 2');
  const planner = roleStep('planner');
  env.plan([
    {
      ...planner,
      output: {
        ...planner.output,
        specPath: spec,
        artifacts: [{ path: spec }, { path: '$report' }, { path: '$handoff' }],
      },
      mutate: [
        { path: '$workspace/' + spec, text: revisedSpec },
        { path: '$handoff', text: revisedSpec },
      ],
    },
  ]);
  const planned = env.run(
    '规格修订',
    ['补充搜索合同', '--spec', spec],
    'global:plan',
  );
  assert.equal(planned.status, 0, planned.stderr);
  assert.match(
    readFileSync(join(env.main, 'specs/README.md'), 'utf8'),
    /规格已改变，需重新拆分/,
  );
  assert.equal(cached(env)[0]?.specRevision, 1);
  env.plan([step(set(), task('search_query', [], 2, '带限制的查询'))]);
  const refreshed = env.run(
    '更新绑定规格',
    ['--spec', spec],
    'project:decompose',
  );
  assert.equal(refreshed.status, 0, refreshed.stderr);
  assert.equal(cached(env)[0]?.specRevision, 2);
  assert.doesNotMatch(
    readFileSync(join(env.main, 'specs/README.md'), 'utf8'),
    /需重新拆分/,
  );
  assert.match(readFileSync(overview, 'utf8'), /规划：success/);
  env.plan([step(set(), task('search_query', [], 2, '更改但未增修订'))]);
  assert.equal(
    env.run('无效修订', ['--spec', spec], 'global:decompose').status,
    1,
  );
  assert.match(env.ok(['runs', 'show', '无效修订']), /revision 应为 3/);
  assert.deepEqual(env.details('无效修订').decompositions, []);
  assert.deepEqual(env.occupancies(), []);
});
await test('5.2 三种失败 outcome 保留实际文件和失败原因，已有可用缓存与导航不被替换', (t) => {
  const env = prepare(t);
  env.plan([step()]);
  assert.equal(env.run('就绪', ['--spec', spec], 'global:decompose').status, 0);
  const before = cached(env),
    navigation = readFileSync(join(env.main, 'specs/search/README.md'), 'utf8');
  for (const outcome of [
    'needs_spec_revision',
    'needs_decision',
    'artifact_error',
  ]) {
    const planned = step();
    env.plan([
      {
        ...planned,
        output: {
          ...planned.output,
          status: 'fail',
          outcome,
          summary: '真实缺口 ' + outcome,
        },
      },
    ]);
    assert.equal(
      env.run(outcome, ['--spec', spec], 'global:decompose').status,
      1,
    );
    const details = env.details(outcome);
    assert.equal(details.run.status, 'fail');
    assert.equal(details.agentCalls[0]?.call.status, 'fail');
    assert.deepEqual(details.decompositions, []);
    assert.match(env.ok(['runs', 'show', outcome]), new RegExp(outcome));
    assert.ok(existsSync(join(env.main, setPath)));
    assert.deepEqual(cached(env), before);
    assert.equal(
      readFileSync(join(env.main, 'specs/search/README.md'), 'utf8'),
      navigation,
    );
  }
  assert.deepEqual(env.occupancies(), []);
});
await test('5.2 参数在准入前拒绝，缺失或别名规格不调用模型，失败后同 ID 不改变绑定', (t) => {
  const env = prepare(t),
    before = env.records();
  for (const args of [
    [],
    ['--spec', '../spec.md'],
    ['多余请求', '--spec', spec],
  ])
    assert.equal(env.run('参数', args, 'global:decompose').status, 2);
  assert.deepEqual(env.records(), before);
  env.plan([step()]);
  assert.equal(
    env.run('缺失', ['--spec', 'specs/missing/spec.md'], 'global:decompose')
      .status,
    1,
  );
  symlinkSync(join(env.main, 'specs/search'), join(env.main, 'specs/alias'));
  assert.equal(
    env.run('别名', ['--spec', 'specs/alias/spec.md'], 'project:decompose')
      .status,
    1,
  );
  assert.equal(env.state().length, 0);
  const failed = step();
  env.plan([
    {
      ...failed,
      output: { ...failed.output, status: 'fail', outcome: 'needs_decision' },
    },
  ]);
  assert.equal(env.run('绑定', ['--spec', spec], 'global:decompose').status, 1);
  mkdirSync(join(env.main, 'specs/other'));
  writeFileSync(join(env.main, 'specs/other/spec.md'), specText);
  assert.equal(
    env.run('绑定', ['--spec', 'specs/other/spec.md'], 'global:decompose')
      .status,
    1,
  );
  assert.match(env.ok(['runs', 'show', '绑定']), /不能改变拆分目标/);
  assert.equal(env.state().length, 1);
  assert.deepEqual(env.occupancies(), []);
});
await test('5.2 ready 输出的错位、缺失工件、无效 ID、成员与依赖不能登记', (t) => {
  const env = prepare(t);
  const cases = [
    {
      name: '状态不匹配',
      planned: {
        ...step(),
        output: { ...step().output, status: 'fail', outcome: 'ready' },
      },
      error: /只有 ready/,
    },
    {
      name: '重复元数据',
      planned: step(
        set().replace(
          'schema_version: 1',
          'schema_version: 1\nschema_version: 1',
        ),
      ),
      error: /YAML 元数据无效/,
    },
    {
      name: '成员越界',
      planned: step(
        set().replace(taskPath('search_filter'), 'specs/search/outside.md'),
      ),
      error: /绑定 tickets 目录/,
    },
    {
      name: '错位集合',
      planned: {
        ...step(),
        output: {
          ...step().output,
          ticketSetPath: 'specs/other/ticket-set.md',
        },
      },
      error: /ticketSetPath/,
    },
    {
      name: '错规格',
      planned: step(
        set().replace(
          'source_spec: ' + spec,
          'source_spec: specs/other/spec.md',
        ),
      ),
      error: /source_spec/,
    },
    {
      name: '缺失成员',
      planned: { ...step(), mutate: step().mutate.slice(0, 2) },
      error: /不存在或为空/,
    },
    {
      name: '无效ID',
      planned: step(set(), task('other_query')),
      error: /完整 ID/,
    },
    {
      name: '未知依赖',
      planned: step(set(), task('search_query', ['search_unknown'])),
      error: /未知前置任务/,
    },
    {
      name: '依赖循环',
      planned: step(set(), task('search_query', ['search_filter'])),
      error: /依赖循环/,
    },
    {
      name: '重复成员',
      planned: step(
        set().replace(taskPath('search_filter'), taskPath('search_query')),
      ),
      error: /tickets 存在重复/,
    },
    {
      name: '空集合',
      planned: step(set().replace(/tickets:[\s\S]*?\n---/, 'tickets: []\n---')),
      error: /至少包含一个/,
    },
    {
      name: '错误元数据',
      planned: step(
        set(),
        task('search_query').replace('kind: behavior', 'kind: unknown'),
      ),
      error: /kind\/profile/,
    },
    {
      name: '报告缺失',
      planned: { ...step(), report: false },
      error: /不存在或为空/,
    },
  ];
  for (const scenario of cases) {
    rmSync(join(env.main, directory), { recursive: true, force: true });
    env.plan([scenario.planned]);
    assert.equal(
      env.run(scenario.name, ['--spec', spec], 'global:decompose').status,
      1,
    );
    const details = env.details(scenario.name);
    assert.equal(details.agentCalls[0]?.call.status, 'fail');
    assert.deepEqual(details.decompositions, []);
    assert.deepEqual(cached(env), []);
    assert.match(env.ok(['runs', 'show', scenario.name]), scenario.error);
    assert.deepEqual(env.occupancies(), []);
  }
});
await test('5.2 指定与新建工作树读取自己的规格，未提交主树定义不会带入，机器索引按树隔离', (t) => {
  const env = prepare(t),
    linked = join(env.directory, 'linked');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  env.plan([step()]);
  assert.equal(
    env.run(
      '缺工作树资料',
      ['--cwd', linked, '--spec', spec],
      'global:decompose',
    ).status,
    1,
  );
  assert.equal(env.state().length, 0);
  git(env.main, 'add', spec);
  git(env.main, 'commit', '-m', '保存搜索规格');
  git(linked, 'merge', '--ff-only', 'main');
  assert.equal(
    env.run(
      '指定树',
      ['--cwd', linked, '--spec', spec],
      'project:decompose',
      env.directory,
    ).status,
    0,
  );
  assert.ok(existsSync(join(linked, setPath)));
  assert.equal(existsSync(join(env.main, setPath)), false);
  env.plan([step()]);
  const fresh = join(env.directory, 'fresh');
  const created = env.run(
    '新建树',
    [
      '--cwd',
      env.main,
      '--new-worktree',
      '--branch',
      'fresh',
      '--worktree-dir',
      fresh,
      '--spec',
      spec,
    ],
    'global:decompose',
    env.directory,
  );
  assert.equal(created.status, 0, created.stderr);
  assert.ok(existsSync(join(fresh, setPath)));
  assert.deepEqual(
    cached(env)
      .map((row) => row.workspacePath)
      .sort(),
    [fresh, linked].sort(),
  );
  assert.equal(existsSync(join(env.main, setPath)), false);
  assert.deepEqual(env.occupancies(), []);
});
await test('5.2 越界修改只读规格被恢复，取消保留任务现场和日志，均不登记', async (t) => {
  const env = prepare(t),
    head = git(env.main, 'rev-parse', 'HEAD');
  env.plan([
    {
      ...step(),
      mutate: [
        ...step().mutate,
        { path: '$workspace/' + spec, text: '越界修改规格' },
      ],
    },
  ]);
  assert.equal(env.run('越界', ['--spec', spec], 'global:decompose').status, 1);
  assert.equal(readFileSync(join(env.main, spec), 'utf8'), specText);
  assert.deepEqual(env.details('越界').decompositions, []);
  env.plan([{ ...step(), status: 'hang' }]);
  const running = env.start('取消拆分', ['--spec', spec], 'global:decompose');
  try {
    await env.ready(running);
    assert.ok(running.child.kill('SIGINT'));
    const result = await env.bounded(running);
    assert.equal(result.status, 130, result.stderr);
    const details = env.details('取消拆分');
    assert.equal(details.run.status, 'cancelled');
    assert.equal(details.agentCalls[0]?.call.status, 'cancelled');
    assert.deepEqual(details.decompositions, []);
    assert.ok(existsSync(join(env.main, setPath)));
    assert.match(env.ok(['runs', 'logs', '取消拆分']), /真实角色诊断/);
  } finally {
    if (running.child.exitCode === null) running.child.kill('SIGINT');
    await env.bounded(running);
  }
  assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
  assert.deepEqual(env.occupancies(), []);
});
for (const mode of [
  'register',
  'overview',
  'index',
  'machine-index',
  'conflict',
])
  await test(`5.2 ${mode} 发布故障保留成功调用、文件和实际进度；查询失败并释放占用`, async (t) => {
    const env = prepare(t);
    env.plan([step()]);
    env.env.SOFA_TEST_PLANNING_FAILURE = mode;
    env.env.SOFA_TEST_PUBLICATION_TABLE = 'decomposition_publications';
    const fixture = fileURLToPath(
      new URL('./fixtures/planning-failure.ts', import.meta.url),
    );
    const result = await env.bounded(
      env.start('发布故障', ['--spec', spec], 'global:decompose', fixture),
    );
    assert.equal(result.status, 1, result.stderr);
    const details = env.details('发布故障');
    assert.equal(details.agentCalls[0]?.call.status, 'success');
    assert.equal(details.run.status, 'fail');
    assert.equal(readFileSync(join(env.main, setPath), 'utf8'), set());
    if (mode === 'register') assert.deepEqual(details.decompositions, []);
    else {
      assert.equal(
        details.decompositions[0]?.state,
        mode === 'overview' ? 'registered' : 'overview-written',
      );
      assert.match(
        details.decompositions[0]?.error ?? '',
        mode === 'conflict' ? /拒绝覆盖/ : /注入/,
      );
    }
    if (mode === 'conflict')
      assert.equal(
        readFileSync(join(env.main, 'specs/README.md'), 'utf8'),
        '人工并发修改索引',
      );
    assert.match(
      env.ok(['runs', 'show', '发布故障']),
      mode === 'conflict' ? /拒绝覆盖/ : /注入/,
    );
    assert.deepEqual(cached(env), []);
    assert.deepEqual(env.occupancies(), []);
  });
