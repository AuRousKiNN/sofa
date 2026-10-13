import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { scenarios } from '../support/environment.js';

const scenario = scenarios(async (env) => {
  await env.initialize();
});
const specification = '---\nrevision: 1\n---\n# 搜索\n用户可以搜索已有条目。\n';
const plan = {
  files: {
    '$WORKSPACE/specs/search/spec.md': specification,
    '$REPORT/planner.md': '规划已完成',
    '$HANDOFF/plan.md': specification,
  },
  output: {
    status: 'success',
    summary: '形成搜索规格',
    artifacts: [
      { path: 'specs/search/spec.md' },
      { path: '$REPORT/planner.md' },
      { path: '$HANDOFF/plan.md' },
    ],
    handoff: '',
    specPath: 'specs/search/spec.md',
    commitMessage: '新增搜索规格',
  },
};
const ticket = 'specs/search/spec.tickets/tickets/search_ui.md';
const ticketSet = 'specs/search/spec.tickets/ticket-set.md';
const decomposition = {
  files: {
    '$WORKSPACE/specs/search/spec.tickets/ticket-set.md': `---\nschema_version: 1\nrevision: 1\nsource_spec: specs/search/spec.md\ntickets: [${ticket}]\n---\n# 搜索任务\n`,
    '$WORKSPACE/specs/search/spec.tickets/tickets/search_ui.md':
      '---\nschema_version: 1\nid: search_ui\nrevision: 1\nkind: behavior\nprofile: standard\nblocked_by: []\nrequirements: [搜索]\n---\n# 实现搜索\n验收：能够找到已有条目。\n',
    '$REPORT/decomposer.md': '拆分完成',
  },
  output: {
    status: 'success',
    summary: '拆成一项任务',
    artifacts: [
      { path: ticketSet },
      { path: ticket },
      { path: '$REPORT/decomposer.md' },
    ],
    handoff: '',
    outcome: 'ready',
    ticketSetPath: ticketSet,
    commitMessage: '拆分搜索任务',
  },
};
scenario(
  'plan 形成规格、概览和索引且不自动提交，缺少目标提前拒绝',
  async (env) => {
    const head = await env.git('rev-parse', 'HEAD');
    await writeFile(join(env.state, 'codex.json'), JSON.stringify([plan]));
    await env.cli([
      'run',
      'global:plan',
      '搜索条目',
      '--spec-dir',
      'specs/search',
      '--run-id',
      'plan-search',
    ]);
    assert.equal(
      await readFile(join(env.repo, 'specs/search/spec.md'), 'utf8'),
      specification,
    );
    assert.match(
      await readFile(join(env.repo, 'specs/README.md'), 'utf8'),
      /search/,
    );
    assert.match(
      (await env.cli(['runs', 'show', 'plan-search'])).stdout,
      /indexed/,
    );
    assert.equal(await env.git('rev-parse', 'HEAD'), head);
    await env.cli(['run', 'global:plan', '缺少目标'], 2);
  },
);
scenario(
  'decompose 对已有规格生成可选任务，保留规格原文且不实施',
  async (env) => {
    await mkdir(join(env.repo, 'specs/search'), { recursive: true });
    await writeFile(join(env.repo, 'specs/search/spec.md'), specification);
    await writeFile(
      join(env.state, 'codex.json'),
      JSON.stringify([decomposition]),
    );
    await env.cli([
      'run',
      'global:decompose',
      '--spec',
      'specs/search/spec.md',
      '--run-id',
      'decompose-search',
    ]);
    assert.equal(
      await readFile(join(env.repo, 'specs/search/spec.md'), 'utf8'),
      specification,
    );
    assert.match(
      (await env.cli(['runs', 'show', 'decompose-search'])).stdout,
      /search_ui/,
    );
    assert.match(
      await readFile(join(env.repo, ticket), 'utf8'),
      /id: search_ui/,
    );
  },
);
scenario('plan-decompose 在同次运行登记规格和任务', async (env) => {
  await writeFile(
    join(env.state, 'codex.json'),
    JSON.stringify([plan, decomposition]),
  );
  await env.cli([
    'run',
    'global:plan-decompose',
    '搜索条目',
    '--spec-dir',
    'specs/search',
    '--run-id',
    'combined',
  ]);
  const details = await env.cli(['runs', 'show', 'combined']);
  assert.match(details.stdout, /planner/);
  assert.match(details.stdout, /decomposer/);
  assert.match(details.stdout, /search_ui/);
});
scenario('规划缺少决策保留失败结果，组合入口不继续调用拆分', async (env) => {
  const blocked = {
    ...plan,
    output: { ...plan.output, status: 'fail', summary: '需要确认搜索规则' },
  };
  await writeFile(join(env.state, 'codex.json'), JSON.stringify([blocked]));
  await env.cli(
    [
      'run',
      'global:plan-decompose',
      '搜索条目',
      '--spec-dir',
      'specs/search',
      '--run-id',
      'blocked',
    ],
    1,
  );
  assert.equal(
    await readFile(join(env.state, 'codex.json.cursor'), 'utf8'),
    '1',
  );
  assert.match((await env.cli(['runs', 'show', 'blocked'])).stdout, /planner/);
});
