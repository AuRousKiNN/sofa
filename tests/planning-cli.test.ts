import assert from 'node:assert/strict';
import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { specificationIndex } from '../src/modules/storage/index.js';
import { git } from './project-support.js';
import { roleEnvironment, roleStep } from './roles-cli-support.js';

const definition = (revision = 1, title = '搜索功能') =>
  `---\nrevision: ${revision}\n---\n# ${title}\n\n就绪状态：可以实施。\n\nREQ-1 搜索；AC-1 返回匹配结果。\n`;
function planStep(specPath = 'specs/search/spec.md', text = definition()) {
  const step = roleStep('planner');
  return {
    ...step,
    output: {
      ...step.output,
      specPath,
      artifacts: [
        { path: specPath },
        { path: '$report' },
        { path: '$handoff' },
      ],
    },
    mutate: [
      { path: '$workspace/' + specPath, text },
      { path: '$handoff', text },
    ],
  };
}
function cached(env: ReturnType<typeof roleEnvironment>) {
  const db = env.database();
  try {
    return db.db.select().from(specificationIndex).all();
  } finally {
    db.close();
  }
}
for (const source of ['global', 'project'])
  await test(`5.1 ${source} plan 新建及修订从真实 CLI 登记规格，报告本机归属且无 Git 提交`, (t) => {
    const env = roleEnvironment(t);
    const head = git(env.main, 'rev-parse', 'HEAD');
    env.ok(
      ['config', 'unset', '--project', 'quality.checks.test.argv'],
      env.main,
    );
    env.plan([planStep()]);
    const created = env.run(
      '规划',
      ['搜索请求', '--spec-dir', 'specs/search'],
      source + ':plan',
    );
    assert.equal(created.status, 0, created.stderr);
    assert.match(created.stdout, /specification.*specs\/search\/spec.md/s);
    const spec = join(env.main, 'specs/search/spec.md');
    assert.equal(readFileSync(spec, 'utf8'), definition());
    assert.match(
      readFileSync(join(env.main, 'specs/search/README.md'), 'utf8'),
      /搜索功能.*尚未形成执行观察/s,
    );
    assert.match(
      readFileSync(join(env.main, 'specs/README.md'), 'utf8'),
      /\[搜索功能\]\(search\/README.md\).*尚未确认/,
    );
    const first = env.details('规划');
    assert.equal(first.run.status, 'success');
    assert.equal(first.checks.length, 0);
    assert.deepEqual(
      first.phases.map((phase) => phase.status),
      ['success', 'success'],
    );
    assert.equal(first.specifications[0]?.state, 'indexed');
    assert.equal(first.specifications[0]?.revision, 1);
    assert.equal(first.agentCalls[0]?.call.role, 'planner');
    const call = first.agentCalls[0]?.call;
    assert.ok(call);
    assert.equal(
      readFileSync(join(call.directory, 'handoff/plan.md'), 'utf8'),
      definition(),
    );
    assert.ok(existsSync(join(call.directory, 'reports/planner.md')));
    assert.equal(existsSync(join(env.main, 'specs/search/planner.md')), false);
    assert.match(env.ok(['runs', 'show', '规划']), /规格登记.*进度=indexed/);
    assert.match(env.ok(['runs', 'logs', '规划']), /真实角色诊断/);
    const overviewPath = join(env.main, 'specs/search/README.md');
    let overview = readFileSync(overviewPath, 'utf8');
    overview = overview
      .replace('"observedAt": null', '"observedAt": "旧观察"')
      .replace('"baseline": null', '"baseline": "旧代码基线"')
      .replace(
        '尚未形成执行观察。请在实施或复核时整理已有能力和验证证据。',
        '保留工程师的现状说明',
      );
    writeFileSync(overviewPath, overview);
    env.plan([planStep('specs/search/spec.md', definition(2, '修订搜索功能'))]);
    const revised = env.run(
      '修订',
      ['增加过滤', '--spec', 'specs/search/spec.md'],
      source + ':plan',
    );
    assert.equal(revised.status, 0, revised.stderr);
    assert.equal(readFileSync(spec, 'utf8'), definition(2, '修订搜索功能'));
    const changedOverview = readFileSync(overviewPath, 'utf8');
    assert.match(changedOverview, /保留工程师的现状说明/);
    assert.match(changedOverview, /旧代码基线/);
    assert.match(changedOverview, /以上执行观察对应旧定义/);
    assert.equal(env.details('修订').specifications[0]?.revision, 2);
    assert.equal(cached(env)[0]?.revision, 2);
    assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
    assert.equal(git(env.main, 'diff', '--cached'), '');
    assert.deepEqual(env.occupancies(), []);
    assert.match(
      env.ok(['run', source + ':plan', '--help'], env.main),
      /--spec-dir.*--spec/s,
    );
  });

await test('5.1 缺少/互斥目标准入前拒绝；目录冲突与缺失修订不调用 planner，保留已有资料', (t) => {
  const env = roleEnvironment(t);
  const before = env.records();
  for (const [id, args] of [
    ['缺目标', []],
    ['互斥', ['--spec-dir', 'specs/search', '--spec', 'specs/search/spec.md']],
    ['路径越界', ['--spec-dir', '../specs/search']],
  ] as const) {
    const result = env.run(id, ['请求', ...args], 'global:plan');
    assert.equal(result.status, 2, result.stderr);
  }
  assert.deepEqual(env.records(), before);
  mkdirSync(join(env.main, 'specs/search'));
  writeFileSync(join(env.main, 'specs/search/保留.txt'), '已有资料');
  env.plan([planStep()]);
  assert.equal(
    env.run('目录冲突', ['请求', '--spec-dir', 'specs/search'], 'global:plan')
      .status,
    1,
  );
  assert.match(env.ok(['runs', 'show', '目录冲突']), /已被占用/);
  assert.equal(
    readFileSync(join(env.main, 'specs/search/保留.txt'), 'utf8'),
    '已有资料',
  );
  assert.equal(
    env.run(
      '缺失修订',
      ['请求', '--spec', 'specs/missing/spec.md'],
      'project:plan',
    ).status,
    1,
  );
  assert.match(env.ok(['runs', 'show', '缺失修订']), /修订规格不存在/);
  assert.equal(env.state().length, 0);
  assert.deepEqual(env.occupancies(), []);
});

await test('5.1 合法受阻规格可登记，但 planner、阶段与运行保持失败；错位受阻输出不登记', (t) => {
  const env = roleEnvironment(t);
  const text = definition().replace('可以实施', '缺少产品决策');
  const step = planStep('specs/search/spec.md', text);
  env.plan([
    {
      ...step,
      output: { ...step.output, status: 'fail', summary: '需决定搜索范围' },
    },
  ]);
  const result = env.run(
    '受阻',
    ['请求', '--spec-dir', 'specs/search'],
    'global:plan',
  );
  assert.equal(result.status, 1, result.stderr);
  const detail = env.details('受阻');
  assert.equal(detail.run.status, 'fail');
  assert.equal(detail.agentCalls[0]?.call.status, 'fail');
  assert.equal(detail.phases[1]?.status, 'fail');
  assert.equal(detail.specifications[0]?.plannerStatus, 'fail');
  assert.equal(detail.specifications[0]?.state, 'indexed');
  assert.match(
    env.ok(['runs', 'show', '受阻']),
    /需决定搜索范围.*planner=fail/s,
  );
  assert.match(
    readFileSync(join(env.main, 'specs/README.md'), 'utf8'),
    /规划受阻，尚不能实施/,
  );
  const bad = planStep('specs/bad/spec.md');
  env.plan([
    {
      ...bad,
      output: {
        ...bad.output,
        status: 'fail',
        specPath: 'specs/other/spec.md',
        summary: '受阻错位',
      },
    },
  ]);
  assert.equal(
    env.run('受阻错位', ['请求', '--spec-dir', 'specs/bad'], 'project:plan')
      .status,
    1,
  );
  assert.deepEqual(env.details('受阻错位').specifications, []);
  assert.match(env.ok(['runs', 'show', '受阻错位']), /受阻错位/);
  assert.deepEqual(env.occupancies(), []);
});

await test('5.1 空/缺失/错位工件、修订号和交接副本不一致保存真实输出并失败', (t) => {
  const env = roleEnvironment(t);
  const variants = [
    { key: 'empty', text: '  \n', pattern: /不存在或为空/ },
    { key: 'revision', text: definition(2), pattern: /revision 应为 1/ },
    { key: 'handoff', text: definition(), pattern: /交接副本.*不一致/ },
    { key: 'report', text: definition(), pattern: /不存在或为空/ },
    { key: 'path', text: definition(), pattern: /改变了宿主绑定/ },
  ];
  for (const { key, text, pattern } of variants) {
    const spec = `specs/${key}/spec.md`,
      step = planStep(spec, text);
    const bad =
      key === 'handoff'
        ? {
            ...step,
            mutate: [
              step.mutate[0],
              { path: '$handoff', text: '不是当前规格' },
            ],
          }
        : key === 'report'
          ? { ...step, report: false }
          : key === 'path'
            ? {
                ...step,
                output: { ...step.output, specPath: 'specs/other/spec.md' },
              }
            : step;
    env.plan([bad]);
    const result = env.run(
      key,
      ['请求', '--spec-dir', `specs/${key}`],
      'global:plan',
    );
    assert.equal(result.status, 1, result.stderr);
    const detail = env.details(key);
    assert.equal(detail.agentCalls[0]?.call.status, 'fail');
    assert.ok(detail.agentCalls[0]?.call.output);
    assert.deepEqual(detail.specifications, []);
    assert.match(env.ok(['runs', 'show', key]), pattern);
    assert.ok(existsSync(join(env.main, spec)));
  }
  assert.deepEqual(env.occupancies(), []);
});

await test('5.1 指定/新建工作树拥有自己的规格及索引，请求按启动目录读取，不带入主树未提交资料', (t) => {
  const env = roleEnvironment(t);
  env.plan([planStep()]);
  assert.equal(
    env.run('主树规划', ['请求', '--spec-dir', 'specs/search'], 'global:plan')
      .status,
    0,
  );
  const linked = join(env.directory, 'linked');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  writeFileSync(join(env.directory, 'request.md'), '启动目录中的搜索需求');
  assert.equal(
    env.run(
      '新树缺资料',
      ['request.md', '--cwd', linked, '--spec', 'specs/search/spec.md'],
      'global:plan',
      env.directory,
    ).status,
    1,
  );
  assert.equal(existsSync(join(linked, 'specs/search/spec.md')), false);
  env.plan([planStep()]);
  const onLinked = env.run(
    '指定树',
    ['request.md', '--cwd', linked, '--spec-dir', 'specs/search'],
    'project:plan',
    env.directory,
  );
  assert.equal(onLinked.status, 0, onLinked.stderr);
  assert.match(JSON.stringify(env.state()), /启动目录中的搜索需求/);
  assert.ok(existsSync(join(linked, 'specs/search/README.md')));
  const fresh = join(env.directory, 'fresh');
  env.plan([planStep('specs/fresh/spec.md')]);
  const created = env.run(
    '新建树',
    [
      'request.md',
      '--cwd',
      env.main,
      '--new-worktree',
      '--branch',
      'fresh',
      '--worktree-dir',
      fresh,
      '--spec-dir',
      'specs/fresh',
    ],
    'global:plan',
    env.directory,
  );
  assert.equal(created.status, 0, created.stderr);
  assert.ok(existsSync(join(fresh, 'specs/fresh/spec.md')));
  assert.equal(existsSync(join(fresh, 'specs/search/spec.md')), false);
  assert.equal(existsSync(join(env.main, 'specs/fresh')), false);
  assert.match(readFileSync(join(fresh, 'specs/README.md'), 'utf8'), /fresh/);
  assert.equal(cached(env).length, 3);
  assert.deepEqual(env.occupancies(), []);
});

await test('5.1 planner 越界恢复已有内容，取消保留文件及调用事实，均不登记成功规格', async (t) => {
  const env = roleEnvironment(t);
  const head = git(env.main, 'rev-parse', 'HEAD');
  const step = planStep();
  env.plan([
    {
      ...step,
      mutate: [
        ...step.mutate,
        { path: '$workspace/specs/spec.md', text: '越界覆盖' },
      ],
    },
  ]);
  assert.equal(
    env.run('越界', ['请求', '--spec-dir', 'specs/search'], 'global:plan')
      .status,
    1,
  );
  assert.equal(
    readFileSync(join(env.main, 'specs/spec.md'), 'utf8'),
    '保留已跟踪规格',
  );
  assert.deepEqual(env.details('越界').specifications, []);
  const cancelled = planStep('specs/cancel/spec.md');
  env.plan([{ ...cancelled, status: 'hang' }]);
  const running = env.start(
    '取消规划',
    ['请求', '--spec-dir', 'specs/cancel'],
    'global:plan',
  );
  try {
    await env.ready(running);
    assert.ok(running.child.kill('SIGINT'));
    const result = await env.bounded(running);
    assert.equal(result.status, 130, result.stderr);
    const detail = env.details('取消规划');
    assert.equal(detail.run.status, 'cancelled');
    assert.equal(detail.agentCalls[0]?.call.status, 'cancelled');
    assert.deepEqual(detail.specifications, []);
    assert.equal(
      readFileSync(join(env.main, 'specs/cancel/spec.md'), 'utf8'),
      definition(),
    );
    assert.match(env.ok(['runs', 'logs', '取消规划']), /真实角色诊断/);
  } finally {
    if (running.child.exitCode === null) running.child.kill('SIGINT');
    await env.bounded(running);
  }
  assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
  assert.deepEqual(env.occupancies(), []);
});

for (const mode of ['register', 'overview', 'index', 'conflict'])
  await test(`5.1 ${mode} 故障保留调用成功及实际登记进度，运行失败并释放占用`, async (t) => {
    const env = roleEnvironment(t);
    env.plan([planStep()]);
    env.env.SOFA_TEST_PLANNING_FAILURE = mode;
    const fixture = fileURLToPath(
      new URL('./fixtures/planning-failure.ts', import.meta.url),
    );
    const running = env.start(
      '登记故障',
      ['请求', '--spec-dir', 'specs/search'],
      'global:plan',
      fixture,
    );
    const result = await env.bounded(running);
    assert.equal(result.status, 1, result.stderr);
    const detail = env.details('登记故障');
    assert.equal(detail.run.status, 'fail');
    assert.equal(
      detail.agentCalls[0]?.call.status,
      'success',
      result.stderr + result.stdout,
    );
    assert.equal(
      readFileSync(join(env.main, 'specs/search/spec.md'), 'utf8'),
      definition(),
    );
    if (mode === 'register') assert.deepEqual(detail.specifications, []);
    else {
      assert.equal(
        detail.specifications[0]?.state,
        mode === 'overview' ? 'registered' : 'overview-written',
      );
      assert.match(
        detail.specifications[0]?.error ?? '',
        mode === 'conflict' ? /拒绝覆盖/ : /注入/,
      );
      assert.equal(
        existsSync(join(env.main, 'specs/search/README.md')),
        mode === 'index' || mode === 'conflict',
      );
    }
    assert.equal(
      existsSync(join(env.main, 'specs/README.md')),
      mode === 'conflict',
    );
    if (mode === 'conflict')
      assert.equal(
        readFileSync(join(env.main, 'specs/README.md'), 'utf8'),
        '人工并发修改索引',
      );
    assert.match(
      env.ok(['runs', 'show', '登记故障']),
      mode === 'conflict' ? /拒绝覆盖/ : /注入/,
    );
    assert.equal(cached(env).length, 0);
    assert.deepEqual(env.occupancies(), []);
  });

await test('5.1 同 ID 顺序复用核对原绑定；目标符号链接与非受管概览拒绝覆盖', (t) => {
  const env = roleEnvironment(t);
  env.plan([planStep(), planStep()]);
  assert.equal(
    env.run('同ID', ['请求', '--spec-dir', 'specs/search'], 'global:plan')
      .status,
    0,
  );
  const repeated = env.run(
    '同ID',
    ['同一请求', '--spec-dir', 'specs/search'],
    'global:plan',
  );
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(env.details('同ID').specifications.length, 2);
  assert.equal(
    env.run('同ID', ['其他请求', '--spec-dir', 'specs/other'], 'global:plan')
      .status,
    1,
  );
  assert.match(env.ok(['runs', 'show', '同ID']), /不能改变规划目标/);
  assert.equal(env.state().length, 2);
  const outside = join(env.directory, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, join(env.main, 'specs/alias'));
  assert.equal(
    env.run('链接', ['请求', '--spec-dir', 'specs/alias'], 'global:plan')
      .status,
    1,
  );
  assert.equal(existsSync(join(outside, 'spec.md')), false);
  writeFileSync(join(env.main, 'specs/search/README.md'), '人工概览');
  assert.equal(
    env.run(
      '概览冲突',
      ['请求', '--spec', 'specs/search/spec.md'],
      'global:plan',
    ).status,
    1,
  );
  assert.equal(
    readFileSync(join(env.main, 'specs/search/README.md'), 'utf8'),
    '人工概览',
  );
  assert.deepEqual(env.occupancies(), []);
});
