import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { DeliveryBlocker } from '../src/index.js';
import { roleEnvironment, roleStep } from './roles-cli-support.js';
import { git } from './project-support.js';

const spec = 'specs/search/spec.md';
const definition =
  '---\nrevision: 1\n---\n# 搜索功能\n\nREQ-1 搜索返回匹配结果。\n';
function setup(env: ReturnType<typeof roleEnvironment>) {
  mkdirSync(join(env.main, 'specs/search'));
  writeFileSync(join(env.main, spec), definition);
  git(env.main, 'add', spec);
  git(env.main, 'commit', '-m', '定义搜索规格');
}
function builder(text = '实现搜索') {
  return {
    ...roleStep('builder'),
    mutate: [{ path: '$workspace/search.txt', text }],
  };
}
const scout = () => roleStep('scout');
function blocker(
  kind: DeliveryBlocker['kind'],
  changes: Partial<DeliveryBlocker> = {},
): DeliveryBlocker {
  const owner =
    kind === 'implementation'
      ? 'builder'
      : kind === 'check_execution'
        ? 'quality'
        : kind === 'spec_conflict'
          ? 'planner'
          : 'human';
  return {
    id: 'BLOCK-1',
    kind,
    owner,
    description: '需要解除搜索阻塞',
    basis: ['REQ-1'],
    trigger: '搜索用例',
    consequence: '不能匹配',
    evidence: ['实际报告和日志'],
    closure: '按验收条件通过搜索',
    handoff: '由责任方处理后重新评审',
    checks: kind === 'check_execution' ? ['test'] : [],
    preconditions: kind === 'manual_validation' ? '准备交互环境' : '',
    steps: kind === 'manual_validation' ? ['输入查询'] : [],
    passCriteria: kind === 'manual_validation' ? '结果匹配' : '',
    affectedTickets: [],
    invalidatedEvidence: [],
    ...changes,
  };
}
function review(blocking: readonly DeliveryBlocker[] = []) {
  const step = roleStep('reviewer');
  return {
    ...step,
    output: {
      ...step.output,
      approved: !blocking.length,
      findings: [
        {
          requirement: 'REQ-1',
          met: !blocking.length,
          evidence: '本次实际差异及检查日志',
        },
      ],
      blocking,
    },
  };
}
function document() {
  return {
    role: 'documenter',
    output: {
      status: 'success',
      summary: '已起草事实报告和现状',
      artifacts: [{ path: '$executionDraft' }, { path: '$overviewDraft' }],
      handoff: '依据宿主确定结果收尾',
      executionDraftPath: '$executionDraft',
      overviewDraftPath: '$overviewDraft',
      documentedFiles: ['search.txt'],
      commitMessage: '记录搜索实现与验证结果',
    },
    mutate: [
      {
        path: '$executionDraft',
        text: '# 搜索执行报告\n\n实现、检查和评审依据详见本机运行；交付状态由宿主确定。\n',
      },
      {
        path: '$overviewDraft',
        text: '搜索已实现。保留现状与检查依据，未关闭义务详见本次评审。\n',
      },
    ],
  };
}
function success() {
  return [builder(), scout(), review(), document()];
}
function build(
  env: ReturnType<typeof roleEnvironment>,
  id: string,
  source = 'global:build',
  extra: readonly string[] = [],
) {
  return env.run(id, ['--spec', spec, ...extra], source);
}

for (const source of ['global:build', 'project:build'])
  await test(`6.1 ${source} 完整规格交付、真实查询、脏工作区提交和范围验收`, (t) => {
    const env = roleEnvironment(t);
    setup(env);
    const baseline = git(env.main, 'rev-parse', 'HEAD');
    writeFileSync(join(env.main, 'existing.txt'), '工程师已有改动');
    env.plan(success());
    const result = build(env, '交付', source);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const details = env.details('交付');
    assert.equal(details.run.status, 'success');
    assert.equal(details.delivery.checkpoint?.status, 'completed');
    assert.equal(
      details.delivery.reviews[0]?.contents.decision.action,
      'approve',
    );
    assert.equal(details.delivery.acceptances.length, 1);
    assert.equal(details.delivery.acceptances[0]?.accepted, true);
    assert.equal(details.delivery.acceptances[0]?.baseline, baseline);
    const published = details.delivery.publications[0];
    assert.ok(published);
    assert.equal(published.state, 'published');
    assert.equal(published.finishState, 'synced');
    assert.ok(published.commitSha);
    assert.ok(published.projectionCommitSha);
    assert.notEqual(published.commitSha, published.projectionCommitSha);
    assert.equal(git(env.main, 'show', 'HEAD:existing.txt'), '工程师已有改动');
    assert.equal(git(env.main, 'show', 'HEAD:search.txt'), '实现搜索');
    assert.equal(git(env.main, 'status', '--porcelain'), '');
    assert.ok(
      existsSync(join(env.main, published.contents.context.documentPath)),
    );
    const overview = readFileSync(
      join(env.main, 'specs/search/README.md'),
      'utf8',
    );
    assert.match(overview, /验收：通过；范围：整个规格/);
    const navigation = [
      ...overview.matchAll(/\[[^\]]+\]\((executions\/[^)]+)\)/g),
    ];
    assert.ok(navigation.length);
    for (const link of navigation) {
      assert.ok(link[1]);
      assert.ok(
        existsSync(join(env.main, 'specs/search', decodeURIComponent(link[1]))),
      );
    }
    assert.match(
      readFileSync(
        join(env.main, published.contents.context.documentPath),
        'utf8',
      ),
      /finish: 待完成/,
    );
    assert.ok(existsSync(published.contents.handoffPath));
    assert.deepEqual(
      details.agentCalls.map((item) => item.call.role),
      ['builder', 'scout', 'reviewer', 'documenter'],
    );
    assert.match(
      env.ok(['runs', 'show', '交付']),
      /交付检查点：completed.*范围验收/s,
    );
    assert.match(env.ok(['runs', 'logs', '交付']), /真实角色诊断/);
    assert.match(
      env.ok(['run', source, '--cwd', env.main, '--help']),
      /--spec/,
    );
    assert.deepEqual(env.occupancies(), []);
    const head = git(env.main, 'rev-parse', 'HEAD');
    env.ok(['index', '--cwd', env.main]);
    env.ok([
      'recover',
      '--run-id',
      '交付',
      '--execution-id',
      published.executionId,
    ]);
    env.ok(['sync', '--run-id', '交付']);
    assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
    assert.equal(env.state().length, 4);
  });

await test('6.1 实施缺陷先保存修复预算，清除旧结果后重做检查和评审', (t) => {
  const env = roleEnvironment(t);
  setup(env);
  env.plan([
    builder('部分实现'),
    scout(),
    review([blocker('implementation')]),
    builder('修复实现'),
    scout(),
    review(),
    document(),
  ]);
  const result = build(env, '修复');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const details = env.details('修复');
  assert.equal(details.delivery.checkpoint?.checkpoint.repairs, 1);
  assert.equal(details.checks.length, 2);
  assert.deepEqual(
    details.delivery.reviews.map((row) => row.contents.decision.action),
    ['repair', 'approve'],
  );
  assert.equal(git(env.main, 'show', 'HEAD:search.txt'), '修复实现');
  assert.equal(
    details.delivery.checkpoint?.facts.checkIds[0],
    details.checks[1]?.checkId,
  );
  assert.deepEqual(env.occupancies(), []);
});

await test('6.1 只请求已登记补验，保留 builder 并保存补验预算', (t) => {
  const env = roleEnvironment(t);
  setup(env);
  const first = review([
    blocker('check_execution', { basis: ['REQ-1', 'VERIFY-1'] }),
  ]);
  const approved = review();
  env.plan([
    {
      ...builder(),
      mutate: [
        ...builder().mutate,
        { path: '$workspace/empty-evidence.txt', text: '' },
      ],
    },
    scout(),
    {
      ...first,
      output: {
        ...first.output,
        requiredVerification: [
          {
            id: 'VERIFY-1',
            description: '证明搜索验收',
            satisfied: false,
            evidence: [],
          },
        ],
      },
    },
    scout(),
    {
      ...approved,
      output: {
        ...approved.output,
        requiredVerification: [
          {
            id: 'VERIFY-1',
            description: '证明搜索验收',
            satisfied: true,
            evidence: ['empty-evidence.txt', '$report'],
          },
        ],
      },
    },
    document(),
  ]);
  const result = build(env, '补验');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const details = env.details('补验');
  assert.equal(details.delivery.checkpoint?.checkpoint.verifications, 1);
  assert.equal(details.checks.length, 2);
  assert.equal(
    details.agentCalls.filter((row) => row.call.role === 'builder').length,
    1,
  );
  assert.deepEqual(
    details.delivery.reviews.map((row) => row.contents.decision.action),
    ['verify', 'approve'],
  );
});

await test('6.1 修复三轮和补验两轮耗尽后保存交接报告，绝不无限重试或提交', (t) => {
  const env = roleEnvironment(t);
  setup(env);
  const before = git(env.main, 'rev-parse', 'HEAD');
  env.plan([
    ...Array.from({ length: 4 }, (_, index) => [
      builder('修复尝试' + index),
      scout(),
      review([blocker('implementation')]),
    ]).flat(),
    document(),
  ]);
  assert.equal(build(env, '修复耗尽').status, 1);
  const repaired = env.details('修复耗尽');
  assert.equal(repaired.delivery.checkpoint?.checkpoint.repairs, 3);
  assert.equal(repaired.delivery.checkpoint?.status, 'stopped');
  assert.equal(
    repaired.delivery.reviews.at(-1)?.contents.decision.action,
    'handoff',
  );
  assert.match(repaired.run.reason ?? '', /修复预算已耗尽/);
  assert.equal(repaired.delivery.acceptances[0]?.accepted, false);
  assert.equal(repaired.delivery.publications[0]?.state, 'published');
  env.plan([
    builder(),
    ...Array.from({ length: 3 }, () => [
      scout(),
      review([blocker('check_execution')]),
    ]).flat(),
    document(),
  ]);
  assert.equal(build(env, '补验耗尽').status, 1);
  const verified = env.details('补验耗尽');
  assert.equal(verified.delivery.checkpoint?.checkpoint.verifications, 2);
  assert.equal(verified.checks.length, 3);
  assert.match(verified.run.reason ?? '', /补验预算已耗尽/);
  assert.equal(git(env.main, 'rev-parse', 'HEAD'), before);
  assert.deepEqual(env.occupancies(), []);
});

await test('6.1 人工验证及未登记命令交接保留责任和解除条件，评审批准不能覆盖失败检查', (t) => {
  const env = roleEnvironment(t);
  setup(env);
  const head = git(env.main, 'rev-parse', 'HEAD');
  env.plan([
    builder(),
    scout(),
    review([blocker('manual_validation')]),
    document(),
  ]);
  assert.equal(build(env, '人工交接').status, 1);
  assert.match(env.details('人工交接').run.reason ?? '', /human.*解除条件/s);
  env.plan([
    builder(),
    scout(),
    review([blocker('check_execution', { checks: ['arbitrary-command'] })]),
    document(),
  ]);
  assert.equal(build(env, '未登记检查').status, 1);
  assert.match(env.details('未登记检查').run.reason ?? '', /检查未登记/);
  assert.equal(env.details('未登记检查').checks.length, 1);
  env.configure(env.main, 'process.exit(7)');
  env.plan(success());
  assert.equal(build(env, '失败检查').status, 1);
  const failed = env.details('失败检查');
  assert.equal(failed.checks[0]?.check.exitCode, 7);
  assert.equal(failed.delivery.acceptances[0]?.accepted, false);
  assert.equal(failed.agentCalls[2]?.call.status, 'success');
  assert.match(failed.run.reason ?? '', /评审批准不能覆盖检查失败/);
  assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
});

await test('6.1 业务角色失败及矛盾评审停止交付，保留输出且不调用 documenter', (t) => {
  const env = roleEnvironment(t);
  setup(env);
  const failedBuilder = builder();
  env.plan([
    {
      ...failedBuilder,
      output: {
        ...failedBuilder.output,
        status: 'fail',
        summary: '已知实施缺口',
      },
    },
  ]);
  assert.equal(build(env, '实施失败').status, 1);
  assert.equal(env.details('实施失败').delivery.checkpoint?.status, 'stopped');
  assert.equal(env.details('实施失败').agentCalls.length, 1);
  const inconsistent = review([blocker('implementation')]);
  env.plan([
    builder(),
    scout(),
    { ...inconsistent, output: { ...inconsistent.output, approved: true } },
  ]);
  assert.equal(build(env, '矛盾评审').status, 1);
  const rejected = env.details('矛盾评审');
  assert.equal(rejected.delivery.publications.length, 0);
  assert.ok(
    rejected.agentCalls
      .at(-1)
      ?.outputs.some((row) => JSON.stringify(row.gates).includes('评审结论')),
  );
  assert.deepEqual(env.occupancies(), []);
});

await test('6.1 当前终端取消留下真实 stopped 检查点及业务现场，释放本次占用', async (t) => {
  const env = roleEnvironment(t);
  setup(env);
  env.plan([{ ...builder('取消前部分改动'), status: 'hang' }]);
  const running = env.start('取消交付', ['--spec', spec], 'global:build');
  await env.ready(running);
  running.child.kill('SIGINT');
  const result = await env.bounded(running);
  assert.equal(result.status, 130, result.stderr);
  const details = env.details('取消交付');
  assert.equal(details.run.status, 'cancelled');
  assert.equal(details.delivery.checkpoint?.status, 'stopped');
  assert.equal(details.delivery.checkpoint?.checkpoint.build, null);
  assert.equal(details.delivery.publications.length, 0);
  assert.equal(
    readFileSync(join(env.main, 'search.txt'), 'utf8'),
    '取消前部分改动',
  );
  assert.deepEqual(env.occupancies(), []);
});

await test('6.1 已有或新建工作树使用本树规格，主树未提交资料不带入', (t) => {
  const env = roleEnvironment(t);
  setup(env);
  const tree = join(env.directory, '已有交付树');
  git(env.main, 'worktree', 'add', '-b', '已有交付分支', tree);
  env.plan(success());
  assert.equal(
    build(env, '指定树交付', 'global:build', ['--cwd', tree]).status,
    0,
  );
  assert.equal(existsSync(join(env.main, 'search.txt')), false);
  assert.equal(readFileSync(join(tree, 'search.txt'), 'utf8'), '实现搜索');
  const newTree = join(env.directory, '新建交付树');
  env.plan(success());
  assert.equal(
    build(env, '新树交付', 'project:build', [
      '--new-worktree',
      '--worktree-dir',
      newTree,
    ]).status,
    0,
  );
  assert.equal(env.details('新树交付').run.workspacePath, newTree);
  mkdirSync(join(env.main, 'specs/dirty'));
  writeFileSync(join(env.main, 'specs/dirty/spec.md'), definition);
  const missing = env.run(
    '缺失规格',
    ['--spec', 'specs/dirty/spec.md', '--new-worktree'],
    'global:build',
  );
  assert.equal(missing.status, 1);
  assert.equal(env.details('缺失规格').agentCalls.length, 0);
  assert.match(env.details('缺失规格').run.reason ?? '', /规格不存在/);
  assert.deepEqual(env.occupancies(), []);
});

await test('6.1 部分发布由 recover 补齐索引与交接副本，同内容幂等且不覆盖后来概览', async (t) => {
  const env = roleEnvironment(t);
  setup(env);
  env.plan(success());
  env.env.SOFA_TEST_DELIVERY_FAILURE = 'handoff';
  const fixture = fileURLToPath(
    new URL('./fixtures/delivery-failure.ts', import.meta.url),
  );
  const failed = await env.bounded(
    env.start('部分发布', ['--spec', spec], 'global:build', fixture),
  );
  assert.equal(failed.status, 1, failed.stderr + failed.stdout);
  delete env.env.SOFA_TEST_DELIVERY_FAILURE;
  const details = env.details('部分发布'),
    publication = details.delivery.publications[0];
  assert.ok(publication);
  assert.equal(publication.state, 'overview-written');
  assert.equal(publication.finishState, 'pending_finish');
  assert.equal(details.delivery.acceptances.length, 0);
  assert.ok(
    existsSync(join(env.main, publication.contents.context.documentPath)),
  );
  assert.equal(existsSync(publication.contents.handoffPath), false);
  assert.equal(env.cli(['sync', '--run-id', '部分发布']).status, 1);
  assert.match(env.ok(['index', '--cwd', env.main]), /unfinished.*部分发布/s);
  env.ok([
    'recover',
    '--run-id',
    '部分发布',
    '--execution-id',
    publication.executionId,
  ]);
  assert.equal(
    env.details('部分发布').delivery.publications[0]?.state,
    'published',
  );
  assert.ok(existsSync(publication.contents.handoffPath));
  const overview = join(env.main, 'specs/search/README.md');
  writeFileSync(overview, readFileSync(overview, 'utf8') + '\n人工现状补充\n');
  env.ok([
    'recover',
    '--run-id',
    '部分发布',
    '--execution-id',
    publication.executionId,
  ]);
  assert.match(readFileSync(overview, 'utf8'), /人工现状补充/);
  writeFileSync(
    join(env.main, publication.contents.context.documentPath),
    '人工不同报告',
  );
  assert.equal(
    env.cli([
      'recover',
      '--run-id',
      '部分发布',
      '--execution-id',
      publication.executionId,
    ]).status,
    1,
  );
  assert.equal(
    readFileSync(
      join(env.main, publication.contents.context.documentPath),
      'utf8',
    ),
    '人工不同报告',
  );
  assert.equal(env.details('部分发布').run.status, 'fail');
  assert.equal(env.state().length, 4);
  assert.deepEqual(env.occupancies(), []);
});

await test('6.1 索引写入失败后的概览冲突拒绝 recover，保存原始失败和人工修改', async (t) => {
  const env = roleEnvironment(t);
  setup(env);
  env.plan(success());
  env.env.SOFA_TEST_DELIVERY_FAILURE = 'index';
  const result = await env.bounded(
    env.start(
      '发布冲突',
      ['--spec', spec],
      'global:build',
      fileURLToPath(new URL('./fixtures/delivery-failure.ts', import.meta.url)),
    ),
  );
  assert.equal(result.status, 1);
  delete env.env.SOFA_TEST_DELIVERY_FAILURE;
  const publication = env.details('发布冲突').delivery.publications[0];
  assert.ok(publication);
  const overview = join(env.main, 'specs/search/README.md');
  writeFileSync(overview, readFileSync(overview, 'utf8') + '\n人工修改\n');
  const recovery = env.cli([
    'recover',
    '--run-id',
    '发布冲突',
    '--execution-id',
    publication.executionId,
  ]);
  assert.equal(recovery.status, 1);
  assert.match(recovery.stderr, /拒绝覆盖/);
  assert.match(readFileSync(overview, 'utf8'), /人工修改/);
  assert.equal(env.details('发布冲突').delivery.acceptances.length, 0);
  assert.match(env.details('发布冲突').run.reason ?? '', /注入交付 index/);
});

await test('6.1 实施提交失败留下已发布报告及未知结束事实，不签发范围验收', (t) => {
  const env = roleEnvironment(t);
  setup(env);
  env.plan(success());
  const head = git(env.main, 'rev-parse', 'HEAD'),
    hooks = join(env.directory, 'hooks');
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', {
    mode: 0o755,
  });
  git(env.main, 'config', 'core.hooksPath', hooks);
  assert.equal(build(env, '提交失败').status, 1);
  const details = env.details('提交失败'),
    publication = details.delivery.publications[0];
  assert.ok(publication);
  assert.equal(publication.state, 'published');
  assert.equal(publication.finishState, 'pending_finish');
  assert.equal(publication.commitSha, null);
  assert.equal(details.delivery.acceptances.length, 0);
  assert.equal(details.delivery.checkpoint?.status, 'stopped');
  assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
  assert.equal(env.cli(['sync', '--run-id', '提交失败']).status, 1);
  assert.deepEqual(env.occupancies(), []);
});

await test('6.1 范围验收保存后同步提交失败，sync 只补确定事实且保持原运行失败', (t) => {
  const env = roleEnvironment(t);
  setup(env);
  env.plan(success());
  const hooks = join(env.directory, 'hooks'),
    counter = join(env.directory, 'commit-count');
  mkdirSync(hooks);
  writeFileSync(
    join(hooks, 'pre-commit'),
    `#!/bin/sh\nif test -f '${counter}'; then exit 1; fi\ntouch '${counter}'\n`,
    { mode: 0o755 },
  );
  git(env.main, 'config', 'core.hooksPath', hooks);
  assert.equal(build(env, '同步失败').status, 1);
  const details = env.details('同步失败');
  assert.equal(details.delivery.publications[0]?.finishState, 'projected');
  assert.equal(details.delivery.acceptances[0]?.accepted, true);
  assert.equal(details.run.status, 'fail');
  const acceptance = details.delivery.acceptances[0];
  git(env.main, 'config', 'core.hooksPath', '/dev/null');
  env.ok(['sync', '--run-id', '同步失败']);
  const synced = env.details('同步失败');
  assert.equal(synced.delivery.publications[0]?.finishState, 'synced');
  assert.deepEqual(synced.delivery.acceptances[0], acceptance);
  assert.equal(synced.run.status, 'fail');
  assert.equal(synced.delivery.checkpoint?.status, 'stopped');
  const head = git(env.main, 'rev-parse', 'HEAD');
  env.ok(['sync', '--run-id', '同步失败']);
  assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
  assert.equal(env.state().length, 4);
  assert.deepEqual(env.occupancies(), []);
});

await test('6.1 未交付的目标/模式和缺失质量配置明确拒绝，不静默退化', (t) => {
  const env = roleEnvironment(t);
  setup(env);
  env.plan(success());
  assert.equal(env.run('直接请求', ['请求'], 'global:build').status, 2);
  assert.equal(
    env.run('任务目标', ['--ticket', 'search_one'], 'global:build').status,
    2,
  );
  assert.equal(
    env.run('恢复参数', ['--resume', 'previous'], 'global:build').status,
    2,
  );
  assert.equal(env.cli(['runs', 'resume', 'previous']).status, 2);
  env.ok(['index', '--cwd', env.main]);
  assert.doesNotMatch(
    readFileSync(join(env.main, 'specs/README.md'), 'utf8'),
    /search\/README.md/,
  );
  assert.equal(existsSync(join(env.main, 'specs/search/README.md')), false);
  env.ok(
    ['config', 'unset', '--project', 'quality.checks.test.argv'],
    env.main,
  );
  assert.equal(build(env, '缺少检查').status, 2);
  assert.equal(env.state().length, 0);
});

await test('6.1 后续评审丢失既有验证义务时 gate 失败，保留停止现场而不发布', (t) => {
  const env = roleEnvironment(t);
  setup(env);
  const first = review([
    blocker('check_execution', { basis: ['REQ-1', 'VERIFY-1'] }),
  ]);
  env.plan([
    builder(),
    scout(),
    {
      ...first,
      output: {
        ...first.output,
        requiredVerification: [
          {
            id: 'VERIFY-1',
            description: '证明搜索验收',
            satisfied: false,
            evidence: [],
          },
        ],
      },
    },
    scout(),
    review(),
  ]);
  const result = build(env, '丢失义务');
  assert.equal(result.status, 1, result.stderr + result.stdout);
  const details = env.details('丢失义务');
  assert.equal(details.delivery.checkpoint?.checkpoint.verifications, 1);
  assert.equal(
    details.delivery.checkpoint?.checkpoint.previousReview
      ?.requiredVerification[0]?.id,
    'VERIFY-1',
  );
  assert.equal(details.delivery.publications.length, 0);
  assert.equal(details.delivery.acceptances.length, 0);
  assert.ok(
    details.agentCalls
      .at(-1)
      ?.outputs.some((row) =>
        JSON.stringify(row.gates).includes('既有验证义务'),
      ),
  );
  assert.equal(
    details.agentCalls.some((row) => row.call.role === 'documenter'),
    false,
  );
  assert.deepEqual(env.occupancies(), []);
});

await test('6.1 定制工作流不能用声明成功覆盖真实失败检查', (t) => {
  const env = roleEnvironment(t);
  setup(env);
  env.configure(env.main, "console.error('真实失败'); process.exit(7);");
  const path = join(env.main, '.sofa/workflows/common/delivery.ts');
  const original = readFileSync(path, 'utf8');
  const modified = original.replace(
    'checks: quality.checks',
    "checks: quality.checks.map(check => ({ ...check, status: 'passed' as const, passed: true, exitCode: 0 }))",
  );
  assert.notEqual(modified, original);
  writeFileSync(path, modified);
  env.plan(success());
  const result = build(env, '伪造检查', 'project:build');
  assert.equal(result.status, 1, result.stderr + result.stdout);
  const details = env.details('伪造检查');
  assert.match(details.run.reason ?? '', /真实事实不一致/);
  assert.equal(details.checks[0]?.check.status, 'failed');
  assert.equal(details.checks[0]?.check.exitCode, 7);
  assert.equal(details.delivery.checkpoint?.checkpoint.checks.length, 0);
  assert.equal(details.delivery.checkpoint?.status, 'stopped');
  assert.equal(details.delivery.publications.length, 0);
  assert.equal(details.delivery.acceptances.length, 0);
  assert.equal(env.state().length, 1);
  assert.deepEqual(env.occupancies(), []);
});
