import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  array,
  builder,
  buildSteps,
  config,
  issue,
  object,
  review,
  setup,
  stages,
  startWeb,
} from './fixtures/harness.ts';

await test('setup 创建完整配置、采用角色模型且待配置 quality 和工作树命令不会通过', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    ...buildSteps(),
  ]);
  const path = join(f.checkout, 'sofa.json');
  rmSync(path);
  const result = f.run('setup');
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.data.path, realpathSync(path));
  assert.equal(existsSync(join(f.home, '.sofa')), false);
  assert.equal(readFileSync(f.trace, 'utf8'), '');
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const config = object(raw);
  assert.deepEqual(Object.keys(config).sort(), [
    'defaults',
    'maxRepairRounds',
    'project',
    'protectedPaths',
    'quality',
    'roles',
    'version',
    'worktree',
  ]);
  assert.deepEqual(config.defaults, {
    model: 'gpt-6.1-sol',
    reasoningEffort: 'medium',
    fast: false,
    promptFile: null,
    subagents: true,
  });
  const expectedRoles = {
    planner: {
      model: 'gpt-6-astra',
      reasoningEffort: 'high',
      fast: false,
      promptFile: null,
      subagents: true,
    },
    decomposer: {
      model: 'gpt-6-astra',
      reasoningEffort: 'high',
      fast: false,
      promptFile: null,
      subagents: true,
    },
    builder: {
      model: 'gpt-6.1-sol',
      reasoningEffort: 'medium',
      fast: false,
      promptFile: null,
      subagents: true,
    },
    reviewer: {
      model: 'gpt-6-astra',
      reasoningEffort: 'medium',
      fast: false,
      promptFile: null,
      subagents: true,
    },
    retro: {
      model: 'gpt-6.1-sol',
      reasoningEffort: 'medium',
      fast: false,
      promptFile: null,
      subagents: true,
    },
    scout: {
      model: 'gpt-6-sol',
      reasoningEffort: 'high',
      fast: false,
      promptFile: null,
      subagents: true,
    },
  };
  assert.deepEqual(config.roles, expectedRoles);
  assert.equal(config.maxRepairRounds, 2);
  assert.deepEqual(config.protectedPaths, []);
  assert.deepEqual(Object.keys(object(array(config.quality)[0])).sort(), [
    'args',
    'command',
    'cwd',
    'name',
    'passWhen',
    'timeoutMs',
  ]);
  const { loadConfiguration } =
    await import('../dist/modules/settings/index.js');
  const loaded = loadConfiguration(f.checkout);
  for (const [role, value] of Object.entries(loaded.roles)) {
    assert.equal('promptFile' in value, false, role);
    assert.equal('prompt' in value, false, role);
  }
  assert.equal(loaded.quality[0]?.timeoutMs, undefined);
  assert.ok(loaded.worktree?.create);
  const target = join(f.root, '待配置工作树');
  config.project = '模板项目';
  writeFileSync(path, JSON.stringify(config));
  const worktrees = f.git('worktree', 'list', '--porcelain');
  const worktree = f.run('worktree', 'create', 'template', '--path', target);
  assert.equal(worktree.code, 1, worktree.stderr);
  assert.match(worktree.stderr, /请先配置 sofa.json 中的 worktree.create/);
  assert.equal(existsSync(target), false);
  assert.equal(f.git('worktree', 'list', '--porcelain'), worktrees);
  assert.equal(existsSync(join(f.home, '.sofa')), false);
  config.maxRepairRounds = 0;
  writeFileSync(path, JSON.stringify(config));
  f.git('add', 'sofa.json');
  f.git('commit', '-qm', '使用模板检查');
  const quality = f.run('build', '实施任务');
  assert.equal(quality.code, 1, quality.stderr);
  assert.equal(quality.data.status, 'completed');
  assert.equal(quality.data.acceptance, 'failed');
  const detail = f.run('show', String(quality.data.runId)).data;
  assert.equal(object(stages(detail, 'quality')[0]?.result).passed, false);
  config.quality = [
    {
      name: '已确认检查',
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      cwd: '.',
      timeoutMs: 1000,
    },
  ];
  writeFileSync(path, JSON.stringify(config));
  f.git('add', 'sofa.json');
  f.git('commit', '-qm', '配置实际检查');
  assert.equal(f.run('build', '实施任务').code, 0);
});

await test('setup 支持 --cwd，拒绝覆盖文件及符号链接并诊断无效目录', (t) => {
  const f = setup(t, []);
  const path = join(f.checkout, 'sofa.json');
  const before = readFileSync(path, 'utf8');
  assert.equal(f.run('setup').code, 2);
  assert.equal(readFileSync(path, 'utf8'), before);
  const target = join(f.root, 'new-project');
  mkdirSync(target);
  assert.equal(f.run('setup', '--cwd', target).code, 0);
  assert.equal(readFileSync(path, 'utf8'), before);
  rmSync(join(target, 'sofa.json'));
  symlinkSync(path, join(target, 'sofa.json'));
  assert.equal(f.run('setup', '--cwd', target).code, 2);
  assert.equal(readFileSync(path, 'utf8'), before);
  assert.equal(lstatSync(join(target, 'sofa.json')).isSymbolicLink(), true);
  rmSync(join(target, 'sofa.json'));
  symlinkSync(join(target, 'missing.json'), join(target, 'sofa.json'));
  assert.equal(f.run('setup', '--cwd', target).code, 2);
  assert.equal(existsSync(join(target, 'missing.json')), false);
  assert.equal(f.run('setup', '--cwd', path).code, 2);
  assert.equal(f.run('setup', '--cwd', join(f.root, 'missing')).code, 2);
});

await test('所有角色允许联网并保留各自文件权限和审批策略', (t) => {
  const f = setup(t, [
    { role: 'planner', output: { summary: '规划', issue } },
    {
      role: 'decomposer',
      output: {
        summary: '拆分',
        tasks: [{ issue, parent: null, blockedBy: [] }],
      },
    },
    { role: 'builder', output: builder('实现', '实现') },
    { role: 'reviewer', output: review() },
    { role: 'scout', output: { summary: '调查', findings: [] } },
  ]);
  for (const workflow of ['plan', 'decompose', 'build', 'scout']) {
    const result = f.run(workflow, '验证角色权限');
    assert.equal(result.code, 0, result.stderr);
    const detail = f.run('show', String(result.data.runId)).data;
    for (const stage of array(detail.stages).map(object)) {
      if (
        !['planner', 'decomposer', 'builder', 'reviewer', 'scout'].includes(
          String(stage.key),
        )
      )
        continue;
      const actual = object(object(stage.result).actual);
      if (stage.key === 'reviewer') {
        assert.match(
          String(object(stage.result).instructions),
          /Issue both sub-agent calls together, in the foreground, and aggregate the reports they return/,
        );
        assert.doesNotMatch(
          String(object(stage.result).instructions),
          /\{\{review_execution\}\}/,
        );
      }
      assert.equal(object(actual.sandbox).networkAccess, true);
      const readonly = stage.key === 'scout' || stage.key === 'reviewer';
      assert.equal(actual.approvalPolicy, readonly ? 'never' : 'on-request');
      assert.equal(actual.approvalsReviewer, readonly ? 'user' : 'auto_review');
      assert.equal(
        object(actual.sandbox).type,
        readonly ? 'readOnly' : 'workspaceWrite',
      );
    }
  }
  const starts = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .filter((entry) => entry.instructions !== undefined);
  assert.equal(starts.length, 5);
  for (const entry of starts) {
    const readonly = entry.role === 'scout' || entry.role === 'reviewer';
    assert.deepEqual(entry.config, {
      'agents.enabled': true,
      ...(readonly
        ? {
            'permissions.sofa-readonly': {
              filesystem: { ':root': 'read' },
              network: { enabled: true },
            },
          }
        : { 'sandbox_workspace_write.network_access': true }),
    });
    assert.equal(entry.permissions, readonly ? 'sofa-readonly' : undefined);
    assert.equal(entry.sandbox, readonly ? undefined : 'workspace-write');
    assert.equal(entry.approvalPolicy, readonly ? 'never' : 'on-request');
    assert.equal(entry.approvalsReviewer, readonly ? undefined : 'auto_review');
  }
});
await test('fast 继承与角色覆盖传入每次 turn，历史记录兼容旧设置', async (t) => {
  const cases = [
    { values: {}, expected: undefined },
    { values: { defaults: { fast: true } }, expected: true },
    { values: { defaults: { fast: false } }, expected: false },
    {
      values: { defaults: { fast: true }, roles: { scout: { fast: false } } },
      expected: false,
    },
    {
      values: { defaults: { fast: false }, roles: { scout: { fast: true } } },
      expected: true,
    },
  ];
  const output = { summary: '调查完成', findings: [] };
  const f = setup(
    t,
    cases.map(() => ({ role: 'scout', replies: ['invalid', output] })),
  );
  const { savedAgent } = await import('../dist/modules/execution/saved.js');
  for (const { values, expected } of cases) {
    config(f, { defaults: {}, roles: {}, ...values });
    const run = f.run('scout', '调查 fast');
    assert.equal(run.code, 0, run.stderr);
    const detail = f.run('show', String(run.data.runId)).data;
    const record = object(stages(detail, 'scout')[0]?.result);
    assert.equal(object(record.settings).fast, expected);
    const snapshot = object(object(array(detail.executions)[0]).config);
    assert.equal(
      object(object(snapshot.roles).scout ?? snapshot.defaults).fast,
      expected,
    );
    const legacy = { ...record, settings: { ...object(record.settings) } };
    delete legacy.settings.fast;
    assert.equal(savedAgent(legacy, 'scout').settings.fast, undefined);
    assert.throws(
      () => savedAgent({ ...record, settings: { fast: null } }, 'scout'),
      /记录无效/,
    );
  }
  const trace = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown));
  assert.deepEqual(
    trace.map((entry) => entry.serviceTier),
    cases.flatMap(({ expected }) =>
      Array<string | undefined>(3).fill(
        expected === undefined ? undefined : expected ? 'fast' : 'default',
      ),
    ),
  );
  assert.deepEqual(
    trace
      .filter((entry) => entry.method)
      .map((entry) => object(entry.config)['features.fast_mode']),
    cases.map(({ expected }) => (expected ? true : undefined)),
  );
});
await test('fast 非布尔值在启动前拒绝，不调用 Codex', (t) => {
  const f = setup(t, []);
  config(f, { defaults: { fast: 'true' } });
  const run = f.run('scout', '不应执行');
  assert.equal(run.code, 2, run.stderr);
  assert.match(run.stderr, /fast 必须是布尔值/);
  assert.equal(readFileSync(f.trace, 'utf8'), '');
  assert.deepEqual(f.run('runs').raw, []);
});

await test('subagents 按角色覆盖默认值，scout 保留只读调查规则及空结果', async (t) => {
  const cases = [
    { values: {}, expected: true },
    { values: { defaults: { subagents: false } }, expected: false },
    {
      values: {
        defaults: { subagents: false },
        roles: { scout: { subagents: true } },
      },
      expected: true,
    },
    {
      values: {
        defaults: { subagents: true },
        roles: { scout: { subagents: false } },
      },
      expected: false,
    },
    { values: { roles: { scout: {} } }, expected: true },
  ];
  const f = setup(
    t,
    cases.map(() => ({
      role: 'scout',
      output: { summary: '没有相关实现', findings: [] },
    })),
  );
  const { savedAgent } = await import('../dist/modules/execution/saved.js');
  for (const { values, expected } of cases) {
    config(f, { defaults: {}, roles: {}, ...values });
    const run = f.run('scout', '定位实现');
    assert.equal(run.code, 0, run.stderr);
    const detail = f.run('show', String(run.data.runId)).data;
    const record = object(stages(detail, 'scout')[0]?.result);
    assert.equal(object(record.settings).subagents, expected);
    assert.equal('subagents' in object(record.actual), false);
    const snapshot = object(object(array(detail.executions)[0]).config);
    const snapshotSettings = object(
      object(snapshot.roles).scout ?? snapshot.defaults,
    );
    assert.equal(snapshotSettings.subagents, expected);
    assert.deepEqual(object(record.result).findings, []);
    const instructions = String(record.instructions);
    assert.match(instructions, /Give exact paths/);
    assert.match(instructions, /exit status/);
    assert.match(instructions, /Never create, modify, or delete files/);
    assert.match(instructions, /SOFA scout JSON contract/);
    assert.match(instructions, /host stores the report in the run record/);
    if (expected) {
      assert.match(instructions, /不同线索或目录/);
      assert.match(instructions, /自包含的只读调查/);
      assert.match(instructions, /等待所有已创建的子 agent 汇报/);
      assert.match(instructions, /几次搜索/);
      assert.match(instructions, /不显式指定子 agent 的模型或推理强度/);
    } else {
      assert.match(instructions, /子 agent 能力已关闭/);
      assert.doesNotMatch(instructions, /同时调查不同线索/);
    }
    const legacy = { ...record, settings: { ...object(record.settings) } };
    delete legacy.settings.subagents;
    assert.equal('subagents' in savedAgent(legacy, 'scout').settings, false);
    assert.throws(
      () =>
        savedAgent(
          {
            ...record,
            settings: { ...object(record.settings), subagents: null },
          },
          'scout',
        ),
      /记录无效/,
    );
  }
  const starts = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .filter((entry) => entry.instructions !== undefined);
  assert.deepEqual(
    starts.map((entry) => object(entry.config)['agents.enabled']),
    cases.map(({ expected }) => expected),
  );
});
await test('subagents 非布尔值在启动前拒绝，不调用 Codex', (t) => {
  const f = setup(t, []);
  config(f, { defaults: { subagents: 'false' } });
  const run = f.run('scout', '不应执行');
  assert.equal(run.code, 2, run.stderr);
  assert.match(run.stderr, /subagents 必须是布尔值/);
  assert.equal(readFileSync(f.trace, 'utf8'), '');
  assert.deepEqual(f.run('runs').raw, []);
});

await test('关闭 reviewer 委派仍分别审查两维，builder 可独立开启且不等待子活动配对', async (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      output: builder('已有实现', '无需改动'),
      notifications: [
        {
          method: 'item/completed',
          params: {
            item: {
              id: 'unpaired',
              type: 'subAgentActivity',
              kind: 'started',
              agentThreadId: 'child',
            },
          },
        },
      ],
    },
    { role: 'reviewer', output: review() },
  ]);
  config(f, {
    defaults: { subagents: false },
    roles: { builder: { subagents: true } },
  });
  const run = f.run('build', '审查已有实现');
  assert.equal(run.code, 0, run.stderr);
  const detail = f.run('show', String(run.data.runId)).data;
  const reviewer = object(stages(detail, 'reviewer')[0]?.result);
  assert.equal(object(reviewer.settings).subagents, false);
  assert.match(
    String(reviewer.instructions),
    /Complete the Standards review and then the Spec review in the current thread/,
  );
  assert.doesNotMatch(
    String(reviewer.instructions),
    /Spawn both sub-agents|Both axes run as \*\*parallel|Issue both sub-agent calls together|sub-agent prompt|\{\{review_execution\}\}/,
  );
  assert.ok(object(reviewer.result).standards);
  assert.ok(object(reviewer.result).spec);
  const web = await startWeb(t, f);
  const events = array(
    (await web.get(`/api/runs/${String(run.data.runId)}/events`)).data.events,
  ).map(object);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.status, 'started');
  const starts = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .filter((entry) => entry.instructions !== undefined);
  assert.deepEqual(
    starts.map((entry) => [entry.role, object(entry.config)['agents.enabled']]),
    [
      ['builder', true],
      ['reviewer', false],
    ],
  );
});
await test('Codex 拒绝角色开关时保存错误，不静默重试或启动 turn', (t) => {
  const f = setup(t, [
    { role: 'scout', threadError: 'unsupported agents.enabled' },
  ]);
  const run = f.run('scout', '验证开关');
  assert.equal(run.code, 1, run.stderr);
  const detail = f.run('show', String(run.data.runId)).data;
  const record = object(stages(detail, 'scout')[0]?.result);
  assert.match(String(record.error), /unsupported agents.enabled/);
  assert.equal(object(record.settings).subagents, true);
  assert.deepEqual(record.turns, []);
  assert.doesNotMatch(readFileSync(f.trace, 'utf8'), /"input":/);
});
await test('reviewer 实际未开启网络时中断，恢复审查重新应用只读联网权限', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('实现', '实现') },
    { role: 'reviewer', networkAccess: false, output: review() },
    { role: 'reviewer', output: review() },
  ]);
  const first = f.run('build', '验证审查网络权限');
  assert.equal(first.code, 1, first.stderr);
  const detail = f.run('show', String(first.data.runId)).data;
  const record = object(stages(detail, 'reviewer')[0]?.result);
  assert.match(String(record.error), /Codex 未采用请求的权限设置/);
  assert.deepEqual(record.turns, []);
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  const trace = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown));
  const reviews = trace.filter(
    (entry) => entry.role === 'reviewer' && entry.instructions !== undefined,
  );
  assert.equal(reviews.length, 2);
  assert.ok(reviews.every((entry) => entry.permissions === 'sofa-readonly'));
  const final = f.run('show', String(first.data.runId)).data;
  assert.deepEqual(
    object(object(stages(final, 'reviewer')[0]?.result).actual).sandbox,
    { type: 'readOnly', networkAccess: true },
  );
});
await test('Codex 未采用自动审批时在执行 turn 前拒绝写入角色调用', (t) => {
  const f = setup(t, [
    {
      role: 'planner',
      approvalsReviewer: 'user',
      output: { summary: '不应执行', issue },
    },
  ]);
  const result = f.run('plan', '验证权限不匹配');
  assert.equal(result.code, 1, result.stderr);
  const detail = f.run('show', String(result.data.runId)).data;
  const record = object(stages(detail, 'planner')[0]?.result);
  assert.match(String(record.error), /Codex 未采用请求的权限设置/);
  assert.equal(record.result, null);
  assert.deepEqual(record.turns, []);
  assert.doesNotMatch(readFileSync(f.trace, 'utf8'), /"input":/);
});

await test('移除文档入口、目标参数与文档角色配置', (t) => {
  const f = setup(t, []);
  const command = f.run('document', '更新说明', '--target', 'README.md');
  assert.equal(command.code, 2);
  assert.match(command.stderr, /unknown command 'document'/);
  const target = f.run('scout', '调查', '--target', 'README.md');
  assert.equal(target.code, 2);
  assert.match(target.stderr, /unknown option '--target'/);
  config(f, { roles: { documenter: {} } });
  const configured = f.run('scout', '调查');
  assert.equal(configured.code, 2);
  assert.match(configured.stderr, /roles.documenter 是未知字段/);
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
});
