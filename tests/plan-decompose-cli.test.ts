import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { specificationIndex, taskIndex } from '../src/modules/storage/index.js';
import { git } from './project-support.js';
import { roleEnvironment, roleStep } from './roles-cli-support.js';

const specPath = (key = 'search') => `specs/${key}/spec.md`;
const setPath = (key = 'search') => `specs/${key}/spec.tickets/ticket-set.md`;
const taskPath = (key: string, name: string) =>
  `specs/${key}/spec.tickets/tickets/${key}_${name}.md`;
const definition = (revision = 1) =>
  `---\nrevision: ${revision}\n---\n# 搜索\n\nREQ-1 查询；REQ-2 过滤。AC-1 返回匹配结果。\n`;
function planner(key = 'search', revision = 1) {
  const step = roleStep('planner');
  return {
    ...step,
    output: {
      ...step.output,
      specPath: specPath(key),
      artifacts: [
        { path: specPath(key) },
        { path: '$report' },
        { path: '$handoff' },
      ],
    },
    mutate: [
      { path: '$workspace/' + specPath(key), text: definition(revision) },
      { path: '$handoff', text: definition(revision) },
    ],
  };
}
function decomposer(key = 'search') {
  const step = roleStep('decomposer');
  const members = ['query', 'filter'].map((name) => taskPath(key, name));
  return {
    ...step,
    output: {
      ...step.output,
      ticketSetPath: setPath(key),
      artifacts: [
        { path: '$report' },
        { path: setPath(key) },
        ...members.map((path) => ({ path })),
      ],
    },
    mutate: [
      {
        path: '$workspace/' + setPath(key),
        text: `---\nschema_version: 1\nrevision: 1\nsource_spec: ${specPath(key)}\ntickets: ${JSON.stringify(members)}\n---\n# 搜索任务集合\n覆盖查询与过滤，验证组合结果。\n`,
      },
      ...['query', 'filter'].map((name) => ({
        path: '$workspace/' + taskPath(key, name),
        text: `---\nschema_version: 1\nid: ${key}_${name}\nrevision: 1\nkind: behavior\nprofile: standard\nblocked_by: ${JSON.stringify(name === 'filter' ? [key + '_query'] : [])}\nrequirements: [REQ-${name === 'query' ? 1 : 2}]\n---\n# ${name}\n实现搜索增量，通过 CLI 验证匹配结果。\n`,
      })),
    ],
  };
}
function cache(env: ReturnType<typeof roleEnvironment>) {
  const db = env.database();
  try {
    return {
      specs: db.db.select().from(specificationIndex).all(),
      tasks: db.db.select().from(taskIndex).all(),
    };
  } finally {
    db.close();
  }
}
for (const source of ['global', 'project'])
  await test(`5.3 ${source} 同次规划并拆分，新建/修订的目标、阶段、定义及索引一致`, (t) => {
    const env = roleEnvironment(t),
      head = git(env.main, 'rev-parse', 'HEAD');
    env.ok(
      ['config', 'unset', '--project', 'quality.checks.test.argv'],
      env.main,
    );
    for (const revision of [1, 2]) {
      env.plan([planner('search', revision), decomposer()]);
      const id = `组合${revision}`;
      const result = env.run(
        id,
        [
          '增加搜索功能',
          ...(revision === 1
            ? ['--spec-dir', 'specs/search']
            : ['--spec', specPath()]),
        ],
        source + ':plan-decompose',
      );
      assert.equal(result.status, 0, result.stderr);
      const details = env.details(id);
      assert.equal(details.run.status, 'success');
      assert.deepEqual(
        details.phases.map((phase) => [phase.info.name, phase.status]),
        [
          ['request', 'success'],
          ['plan', 'success'],
          ['decompose', 'success'],
        ],
      );
      assert.deepEqual(
        details.agentCalls.map(({ call }) => call.role),
        ['planner', 'decomposer'],
      );
      assert.ok(
        details.agentCalls.every(
          ({ call }) =>
            call.runId === id &&
            call.hostProcessId === details.run.hostProcessId,
        ),
      );
      assert.equal(details.checks.length, 0);
      assert.equal(details.specifications[0]?.state, 'indexed');
      assert.equal(details.specifications[0]?.revision, revision);
      assert.equal(details.decompositions[0]?.state, 'indexed');
      assert.equal(details.decompositions[0]?.specRevision, revision);
      assert.equal(
        details.decompositions[0]?.specSha256,
        details.specifications[0]?.sha256,
      );
      assert.deepEqual(
        details.decompositions[0]?.tasks.map(({ id, blockedBy }) => ({
          id,
          blockedBy,
        })),
        [
          { id: 'search_filter', blockedBy: ['search_query'] },
          { id: 'search_query', blockedBy: [] },
        ],
      );
      assert.equal(
        readFileSync(join(env.main, specPath()), 'utf8'),
        definition(revision),
      );
      assert.match(
        readFileSync(join(env.main, 'specs/search/README.md'), 'utf8'),
        /规划：success.*search_filter.*search_query/s,
      );
      assert.match(
        readFileSync(join(env.main, 'specs/README.md'), 'utf8'),
        /2 个任务.*尚未实施或验收/,
      );
      assert.doesNotMatch(
        readFileSync(join(env.main, 'specs/README.md'), 'utf8'),
        /需重新拆分/,
      );
      assert.equal(cache(env).specs[0]?.revision, revision);
      assert.equal(cache(env).tasks[0]?.specRevision, revision);
      const shown = env.ok(['runs', 'show', id]);
      assert.match(shown, /规格登记.*planner=success.*进度=indexed/);
      assert.match(
        shown,
        /任务集合登记.*decomposer=success\/ready.*进度=indexed/,
      );
      assert.match(env.ok(['runs', 'logs', id]), /真实角色诊断/);
      assert.equal(env.state().length, 2);
      assert.deepEqual(env.occupancies(), []);
    }
    assert.match(
      env.ok(['run', source + ':plan-decompose', '--help'], env.main),
      /--spec-dir.*--spec/s,
    );
    assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
    assert.equal(git(env.main, 'diff', '--cached'), '');
  });
await test('5.3 请求文件按启动目录读取，规划结果绑定实际工作树内同一规格与任务', (t) => {
  const env = roleEnvironment(t),
    linked = join(env.directory, 'linked');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  writeFileSync(join(env.directory, 'request.md'), '来自启动目录的请求');
  writeFileSync(join(linked, 'request.md'), '执行树同名文件');
  env.plan([planner('catalog'), decomposer('catalog')]);
  const result = env.run(
    '工作树组合',
    ['./request.md', '--cwd', linked, '--spec-dir', 'specs/catalog'],
    'project:plan-decompose',
    env.directory,
  );
  assert.equal(result.status, 0, result.stderr);
  const details = env.details('工作树组合');
  assert.equal(details.run.workspacePath, linked);
  assert.equal(details.specifications[0]?.specPath, specPath('catalog'));
  assert.equal(details.decompositions[0]?.specPath, specPath('catalog'));
  assert.match(JSON.stringify(env.state()[0]), /来自启动目录的请求/);
  assert.match(JSON.stringify(env.state()[1]), /specs\/catalog\/spec.md/);
  assert.equal(
    readFileSync(join(linked, specPath('catalog')), 'utf8'),
    definition(),
  );
  assert.ok(existsSync(join(linked, setPath('catalog'))));
  assert.equal(existsSync(join(env.main, specPath('catalog'))), false);
  assert.equal(cache(env).tasks[0]?.workspacePath, linked);
  assert.deepEqual(env.occupancies(), []);
});
await test('5.3 planner 失败可登记受阻规格，但不调用 decomposer，阶段与整体保持失败', (t) => {
  const env = roleEnvironment(t),
    step = planner();
  env.plan([
    {
      ...step,
      output: { ...step.output, status: 'fail', summary: '缺少搜索范围决策' },
    },
    decomposer(),
  ]);
  const result = env.run(
    '受阻组合',
    ['搜索请求', '--spec-dir', 'specs/search'],
    'global:plan-decompose',
  );
  assert.equal(result.status, 1, result.stderr);
  const details = env.details('受阻组合');
  assert.equal(details.run.status, 'fail');
  assert.deepEqual(
    details.phases.map((phase) => phase.status),
    ['success', 'fail'],
  );
  assert.deepEqual(
    details.agentCalls.map(({ call }) => call.role),
    ['planner'],
  );
  assert.equal(details.specifications[0]?.plannerStatus, 'fail');
  assert.equal(details.specifications[0]?.state, 'indexed');
  assert.deepEqual(details.decompositions, []);
  assert.equal(existsSync(join(env.main, setPath())), false);
  assert.match(env.ok(['runs', 'show', '受阻组合']), /缺少搜索范围决策/);
  assert.equal(env.state().length, 1);
  assert.deepEqual(env.occupancies(), []);
});
await test('5.3 拆分业务失败保留成功规格、独立阶段结果和任务现场，整体失败', (t) => {
  const env = roleEnvironment(t),
    step = decomposer();
  env.plan([
    planner(),
    {
      ...step,
      output: {
        ...step.output,
        status: 'fail',
        outcome: 'needs_decision',
        summary: '需要任务边界决策',
      },
    },
  ]);
  const result = env.run(
    '拆分受阻',
    ['搜索请求', '--spec-dir', 'specs/search'],
    'global:plan-decompose',
  );
  assert.equal(result.status, 1, result.stderr);
  const details = env.details('拆分受阻');
  assert.equal(details.run.status, 'fail');
  assert.deepEqual(
    details.phases.map((phase) => phase.status),
    ['success', 'success', 'fail'],
  );
  assert.deepEqual(
    details.agentCalls.map(({ call }) => call.status),
    ['success', 'fail'],
  );
  assert.equal(details.specifications[0]?.state, 'indexed');
  assert.deepEqual(details.decompositions, []);
  assert.equal(readFileSync(join(env.main, specPath()), 'utf8'), definition());
  assert.ok(existsSync(join(env.main, setPath())));
  assert.equal(cache(env).specs[0]?.revision, 1);
  assert.deepEqual(cache(env).tasks, []);
  assert.match(env.ok(['runs', 'show', '拆分受阻']), /needs_decision/);
  assert.deepEqual(env.occupancies(), []);
});
await test('5.3 在规划结束与拆分开始的交界取消，已完成规划不改写，拆分未调用', async (t) => {
  const env = roleEnvironment(t),
    ready = join(env.directory, 'boundary.ready');
  env.env.SOFA_TEST_BOUNDARY_READY = ready;
  env.plan([planner(), decomposer()]);
  const fixture = fileURLToPath(
    new URL('./fixtures/plan-decompose-boundary.ts', import.meta.url),
  );
  const running = env.start(
    '交界取消',
    ['搜索请求', '--spec-dir', 'specs/search'],
    'global:plan-decompose',
    fixture,
  );
  try {
    await env.waitFor(() => existsSync(ready), running);
    assert.equal(env.details('交界取消').specifications[0]?.state, 'indexed');
    assert.ok(running.child.kill('SIGINT'));
    const result = await env.bounded(running);
    assert.equal(result.status, 130, result.stderr);
    const details = env.details('交界取消');
    assert.equal(details.run.status, 'cancelled');
    assert.deepEqual(
      details.phases.map((phase) => phase.status),
      ['success', 'success'],
    );
    assert.equal(details.agentCalls.length, 1);
    assert.equal(details.agentCalls[0]?.call.status, 'success');
    assert.equal(details.specifications[0]?.state, 'indexed');
    assert.deepEqual(details.decompositions, []);
    assert.equal(
      readFileSync(join(env.main, specPath()), 'utf8'),
      definition(),
    );
    assert.match(env.ok(['runs', 'logs', '交界取消']), /真实角色诊断/);
    assert.deepEqual(env.occupancies(), []);
  } finally {
    if (running.child.exitCode === null) running.child.kill('SIGINT');
    await env.bounded(running);
  }
});
for (const mode of ['index', 'machine-index'])
  await test(`5.3 ${mode} 索引故障阻止整体成功，保留各阶段与实际登记进度`, async (t) => {
    const env = roleEnvironment(t);
    env.plan([planner(), decomposer()]);
    env.env.SOFA_TEST_PLANNING_FAILURE = mode;
    const fixture = fileURLToPath(
      new URL('./fixtures/planning-failure.ts', import.meta.url),
    );
    const result = await env.bounded(
      env.start(
        '组合索引故障',
        ['搜索请求', '--spec-dir', 'specs/search'],
        'global:plan-decompose',
        fixture,
      ),
    );
    assert.equal(result.status, 1, result.stderr);
    const details = env.details('组合索引故障');
    assert.equal(details.run.status, 'fail');
    assert.ok(
      details.agentCalls.every(({ call }) => call.status === 'success'),
    );
    if (mode === 'index') {
      assert.deepEqual(
        details.phases.map((phase) => phase.status),
        ['success', 'fail'],
      );
      assert.equal(details.specifications[0]?.state, 'overview-written');
      assert.match(details.specifications[0]?.error ?? '', /注入/);
      assert.deepEqual(details.decompositions, []);
      assert.equal(env.state().length, 1);
    } else {
      assert.deepEqual(
        details.phases.map((phase) => phase.status),
        ['success', 'success', 'fail'],
      );
      assert.equal(details.specifications[0]?.state, 'indexed');
      assert.equal(details.decompositions[0]?.state, 'overview-written');
      assert.match(details.decompositions[0]?.error ?? '', /注入/);
      assert.equal(env.state().length, 2);
    }
    assert.deepEqual(cache(env).tasks, []);
    assert.equal(
      readFileSync(join(env.main, specPath()), 'utf8'),
      definition(),
    );
    assert.match(env.ok(['runs', 'show', '组合索引故障']), /注入/);
    assert.match(env.ok(['runs', 'logs', '组合索引故障']), /真实角色诊断/);
    assert.deepEqual(env.occupancies(), []);
  });
await test('5.3 已登记集合的 ID 在 planner 启动前关闭，修订须新运行并保留原事实', (t) => {
  const env = roleEnvironment(t);
  env.plan([planner(), decomposer()]);
  assert.equal(
    env.run(
      '已组合',
      ['请求', '--spec-dir', 'specs/search'],
      'global:plan-decompose',
    ).status,
    0,
  );
  const before = env.details('已组合'),
    cached = cache(env);
  env.plan([planner('search', 2), decomposer()]);
  const result = env.run(
    '已组合',
    ['修订请求', '--spec-dir', 'specs/search'],
    'global:plan-decompose',
  );
  assert.equal(result.status, 1, result.stderr);
  assert.equal(env.state().length, 0);
  const after = env.details('已组合');
  assert.equal(after.run.status, 'fail');
  assert.deepEqual(after.specifications, before.specifications);
  assert.deepEqual(after.decompositions, before.decompositions);
  assert.equal(readFileSync(join(env.main, specPath()), 'utf8'), definition());
  assert.deepEqual(cache(env), cached);
  assert.match(env.ok(['runs', 'show', '已组合']), /已经登记任务集合/);
  assert.deepEqual(env.occupancies(), []);
});
