import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  renameSync,
  readdirSync,
  lstatSync,
  realpathSync,
  readlinkSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';

const cli = resolve('dist/main.js');
const fixture = resolve('scripts/fixtures/codex.ts');
const backgroundControl = `--import=${resolve('scripts/fixtures/background-control.ts')}`;
function object(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return Object.fromEntries(Object.entries(value));
}
function array(value: unknown): unknown[] {
  assert.ok(Array.isArray(value));
  return value;
}
function setup(
  t: { after(fn: () => void): void },
  steps: unknown[],
  maxRepairRounds = 2,
  autoRetro = false,
) {
  const root = mkdtempSync(join(tmpdir(), 'sofa-issue-'));
  t.after(() => {
    if (existsSync(trace))
      for (const line of readFileSync(trace, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)) {
        const entry = object(JSON.parse(line) as unknown);
        if (
          entry.role === 'retro' &&
          entry.method === 'thread/start' &&
          entry.pid
        )
          stopExecutor(entry);
      }
    rmSync(root, { recursive: true, force: true });
  });
  const checkout = join(root, 'checkout'),
    home = join(root, 'home'),
    bin = join(root, 'bin');
  for (const path of [checkout, home, bin]) mkdirSync(path);
  const scenario = join(root, 'scenario.json'),
    trace = join(root, 'trace.jsonl');
  writeFileSync(scenario, JSON.stringify(steps));
  writeFileSync(trace, '');
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  writeFileSync(
    join(bin, 'codex'),
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture)} "$@"\n`,
    { mode: 0o755 },
  );
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    SOFA_FIXTURE: scenario,
    SOFA_TRACE: trace,
    NODE_OPTIONS: backgroundControl,
    SOFA_FIXTURE_AUTO_RETRO: autoRetro ? 'run' : 'skip',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
  function git(...args: string[]) {
    return execFileSync('git', args, {
      cwd: checkout,
      env,
      encoding: 'utf8',
    }).trim();
  }
  git('init', '-q');
  git('config', 'user.name', 'SOFA Test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(
    join(checkout, 'sofa.json'),
    JSON.stringify({
      version: 1,
      quality: [
        {
          name: '检查',
          command: process.execPath,
          args: ['-e', 'process.exit(0)'],
        },
      ],
      maxRepairRounds,
    }),
  );
  writeFileSync(join(checkout, 'README.md'), '初始文档\n');
  git('add', '.');
  git('commit', '-qm', '初始提交');
  const base = git('rev-parse', 'HEAD');
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: checkout,
      env,
      encoding: 'utf8',
      timeout: 20000,
    });
    assert.ifError(result.error);
    const raw: unknown = result.stdout.trim() ? JSON.parse(result.stdout) : {};
    return {
      code: result.status,
      stderr: result.stderr,
      raw,
      data: Array.isArray(raw) ? {} : object(raw),
    };
  }
  return { root, checkout, home, scenario, trace, git, base, run, env };
}
await test('setup 创建完整配置、采用角色模型且待配置 quality 不会通过', async (t) => {
  const f = setup(t, []);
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
    'protectedPaths',
    'quality',
    'roles',
    'version',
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
  const quality = f.run('quality');
  assert.equal(quality.code, 1, quality.stderr);
  assert.equal(quality.data.status, 'completed');
  assert.equal(object(quality.data.result).passed, false);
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
  assert.equal(f.run('quality').code, 0);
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

const issue = {
  url: 'https://github.com/example/project/issues/1',
  title: '规格',
};
await test(
  'web 在角色运行中持续读取事件，工具完成使用新游标且关闭服务不影响记录',
  { timeout: 15000 },
  async (t) => {
    const tool = {
      id: 'pending',
      type: 'commandExecution',
      command: 'pwd',
      status: 'inProgress',
    };
    const f = setup(t, [
      {
        role: 'planner',
        output: { summary: '完成', issue },
        waitForFile: 'release',
        notifications: [
          { method: 'item/started', params: { item: tool } },
          {
            method: 'item/started',
            params: {
              item: {
                type: 'collabAgentToolCall',
                id: 'child',
                tool: 'spawnAgent',
              },
            },
          },
        ],
        deferredNotifications: [
          {
            method: 'item/completed',
            params: {
              item: { ...tool, status: 'completed', aggregatedOutput: 'done' },
            },
          },
        ],
      },
    ]);
    const child = spawn(process.execPath, [cli, 'plan', '实时事件'], {
      cwd: f.checkout,
      env: f.env,
      stdio: 'ignore',
    });
    const ended = once(child, 'exit');
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGTERM');
      await ended;
    });
    const web = await startWeb(t, f);
    let path = '',
      initial: Record<string, unknown> | undefined;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const list = await web.get('/api/runs');
      if (list.status === 200 && array(list.data.runs).length) {
        const run = object(array(list.data.runs)[0]);
        path = `/api/runs/${String(run.id)}/events`;
        const response = await web.get(path);
        if (array(response.data.events).length) {
          initial = response.data;
          assert.equal(run.status, 'running');
          assert.deepEqual(run.recentTools, []);
          break;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(initial, '角色尚未结束时应已保存协作开始事件');
    assert.equal(array(initial.events).length, 1);
    assert.equal(object(array(initial.events)[0]).kind, 'collaboration');
    const event = object(array(initial.events)[0]);
    const diagnostic = await web.get(
      `/api/runs/${String(event.runId)}/attempts/${String(event.attemptId)}`,
    );
    assert.equal(diagnostic.status, 200);
    const attempt = object(diagnostic.data.attempt);
    assert.equal(attempt.status, 'running');
    assert.equal(attempt.endedAt, null);
    const record = object(attempt.result);
    assert.equal(record.input, '实时事件');
    assert.equal(record.threadId, 'thread');
    assert.equal(record.result, null);
    assert.ok(record.actual);
    web.child.kill('SIGTERM');
    await web.ended;
    writeFileSync(join(f.checkout, 'release'), '继续');
    await ended;
    assert.equal(child.exitCode, 0);
    const restarted = await startWeb(t, f);
    const page = (
      await restarted.get(`${path}?after=${String(initial.nextCursor)}`)
    ).data;
    assert.equal(array(page.events).length, 1);
    const completed = object(array(page.events)[0]);
    assert.equal(completed.kind, 'tool');
    assert.equal(completed.resultSummary, 'done');
    assert.equal(typeof completed.startedAt, 'string');
    assert.ok(Number(completed.id) > Number(initial.nextCursor));
  },
);
await test('web 工具事件离线留存，完成后可见且重复通知不重复', async (t) => {
  const started = {
    id: 'shell',
    type: 'commandExecution',
    command: 'pwd',
    status: 'inProgress',
  };
  const completed = {
    ...started,
    status: 'completed',
    aggregatedOutput: '/checkout',
    exitCode: 0,
  };
  const f = setup(t, [
    {
      role: 'planner',
      output: { summary: '已发布', issue },
      notifications: [
        { method: 'item/started', params: { item: started } },
        { method: 'item/completed', params: { item: completed } },
        { method: 'item/completed', params: { item: completed } },
        {
          method: 'item/started',
          params: { item: { ...started, id: 'unfinished' } },
        },
      ],
    },
  ]);
  const run = f.run('plan', '事件留存');
  assert.equal(run.code, 0, run.stderr);
  const web = await startWeb(t, f);
  const response = await web.get(`/api/runs/${String(run.data.runId)}/events`);
  assert.equal(response.status, 200);
  const events = array(response.data.events).map(object);
  assert.equal(events.length, 1);
  const event = events[0]!;
  assert.equal(event.name, 'commandExecution');
  assert.equal(event.status, 'completed');
  assert.equal(event.inputSummary, 'pwd');
  assert.equal(event.resultSummary, '/checkout');
  assert.equal(typeof event.startedAt, 'string');
  assert.equal(typeof event.completedAt, 'string');
  assert.equal(event.threadId, 'thread');
  assert.equal(event.turnId, '1');
  const detail = (await web.get(`/api/runs/${String(run.data.runId)}`)).data;
  const stage = object(array(detail.stages)[0]);
  assert.equal(event.stageId, stage.id);
  assert.equal(event.attemptId, object(array(stage.attempts)[0]).id);
  assert.deepEqual(
    (
      await web.get(
        `/api/runs/${String(run.data.runId)}/events?after=${String(response.data.nextCursor)}`,
      )
    ).data.events,
    [],
  );
  assert.deepEqual(
    (await web.get(`/api/runs/${String(run.data.runId)}/events`)).data,
    response.data,
  );
  assert.deepEqual(
    object(array((await web.get('/api/runs')).data.runs)[0]).recentTools,
    events,
  );
});
await test('plan 从指令发布规格并通过 show 保留 issue 引用', (t) => {
  const f = setup(t, [
    { role: 'planner', output: { summary: '已发布', issue } },
  ]);
  const result = f.run('plan', '为 example/project 规划新功能');
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(object(object(result.data.result).agent).result, {
    role: 'planner',
    summary: '已发布',
    issue,
  });
  const detail = f.run('show', String(result.data.runId));
  assert.equal(array(detail.data.stages).length, 1);
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
  const trace = readFileSync(f.trace, 'utf8');
  assert.match(trace, /Problem Statement/);
  assert.match(trace, /ready-for-agent/);
  assert.doesNotMatch(trace, /Check with the user that these seams/);
});
await test('plan-decompose 明确要求发布全部任务并传入规格 issue，保留两个角色结果与用量', (t) => {
  const tasks = [
    {
      issue: { ...issue, url: 'https://github.com/example/project/issues/2' },
      parent: issue.url,
      blockedBy: [],
    },
  ];
  const plannerUsage = { total: { totalTokens: 10 } },
    decomposerUsage = { total: { totalTokens: 20 } };
  const f = setup(t, [
    {
      role: 'planner',
      output: { summary: '规格已发布', issue },
      usage: plannerUsage,
    },
    {
      role: 'decomposer',
      output: { summary: '任务已发布', tasks },
      usage: decomposerUsage,
    },
  ]);
  const request = '为 example/project 规划并拆分新功能';
  const result = f.run('plan-decompose', request);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.data.status, 'completed');
  assert.equal(result.data.acceptance, 'unknown');
  const agents = array(object(result.data.result).agents).map((entry) =>
    object(object(entry).record),
  );
  assert.deepEqual(
    agents.map((record) => record.role),
    ['planner', 'decomposer'],
  );
  assert.equal(agents[0]?.input, request);
  const decompositionInput = String(agents[1]?.input);
  assert.ok(decompositionInput.includes(issue.url));
  assert.match(decompositionInput, /发布全部任务 issues/);
  assert.match(decompositionInput, /ready-for-agent/);
  assert.match(decompositionInput, /父子和原生阻塞关系/);
  assert.deepEqual(object(agents[0]?.result).issue, issue);
  assert.deepEqual(object(agents[1]?.result).tasks, tasks);
  const expectedUsage = [
    { round: 0, role: 'planner', usage: plannerUsage },
    { round: 0, role: 'decomposer', usage: decomposerUsage },
  ];
  assert.deepEqual(result.data.usage, expectedUsage);
  const detail = f.run('show', String(result.data.runId)).data;
  assert.deepEqual(detail.usage, expectedUsage);
  assert.deepEqual(
    array(detail.stages)
      .map((stage) => object(stage).key)
      .sort(),
    ['decomposer', 'planner'],
  );
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
});
await test('plan-decompose 规划失败时不启动拆分，恢复后继续串联', (t) => {
  const tasks = [
    {
      issue: { ...issue, url: 'https://github.com/example/project/issues/2' },
      parent: issue.url,
      blockedBy: [],
    },
  ];
  const f = setup(t, [
    { role: 'planner', fail: true },
    { role: 'planner', output: { summary: '规格已发布', issue } },
    { role: 'decomposer', output: { summary: '任务已发布', tasks } },
  ]);
  const first = f.run('plan-decompose', '规划并拆分');
  assert.equal(first.code, 1);
  assert.equal(first.data.status, 'interrupted');
  const before = f.run('show', String(first.data.runId)).data;
  assert.equal(stages(before, 'decomposer').length, 0);
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  const detail = f.run('show', String(first.data.runId)).data;
  assert.equal(array(stages(detail, 'planner')[0]?.attempts).length, 2);
  const input = String(object(stages(detail, 'decomposer')[0]?.result).input);
  assert.ok(input.includes(issue.url));
  assert.match(input, /发布全部任务 issues/);
});
await test('plan-decompose 拆分中断后恢复复用规格，不重复规划', (t) => {
  const tasks = [
    {
      issue: { ...issue, url: 'https://github.com/example/project/issues/2' },
      parent: issue.url,
      blockedBy: [],
    },
  ];
  const f = setup(t, [
    { role: 'planner', output: { summary: '规格已发布', issue } },
    { role: 'decomposer', fail: true },
    { role: 'decomposer', output: { summary: '任务已发布', tasks } },
  ]);
  const first = f.run('plan-decompose', '规划并拆分');
  assert.equal(first.code, 1);
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(resumed.data.runId, first.data.runId);
  const detail = f.run('show', String(first.data.runId)).data;
  assert.equal(array(stages(detail, 'planner')[0]?.attempts).length, 1);
  assert.equal(array(stages(detail, 'decomposer')[0]?.attempts).length, 2);
  const input = String(object(stages(detail, 'decomposer')[0]?.result).input);
  assert.ok(input.includes(issue.url));
  assert.match(input, /发布全部任务 issues/);
  assert.match(input, /\n技术恢复：/);
  assert.deepEqual(
    array(object(resumed.data.result).agents).map(
      (entry) => object(object(entry).record).role,
    ),
    ['planner', 'decomposer'],
  );
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
});
await test('decompose 返回任务、父 issue 与原生阻塞关系，使用角色配置', (t) => {
  const tasks = [
    {
      issue: { ...issue, url: 'https://github.com/example/project/issues/2' },
      parent: issue.url,
      blockedBy: [],
    },
    {
      issue: { ...issue, url: 'https://github.com/example/project/issues/3' },
      parent: issue.url,
      blockedBy: ['https://github.com/example/project/issues/2'],
    },
  ];
  const f = setup(t, [
    { role: 'decomposer', output: { summary: '已拆分', tasks } },
  ]);
  const path = join(f.checkout, 'sofa.json');
  writeFileSync(
    path,
    JSON.stringify({
      ...object(JSON.parse(readFileSync(path, 'utf8')) as unknown),
      roles: { decomposer: { reasoningEffort: 'high' } },
    }),
  );
  const result = f.run('decompose', `拆分 ${issue.url}`);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    object(object(object(result.data.result).agent).result).tasks,
    tasks,
  );
  const trace = readFileSync(f.trace, 'utf8');
  assert.match(trace, /expand–contract/);
  assert.match(trace, /native blocking/);
  assert.doesNotMatch(trace, /Iterate until the user approves/);
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
});
const builder = (summary: string, commitMessage: string) => ({
  summary,
  commitMessage,
  scopeExtensions: [],
  remainingIssues: [],
});
const review = (approved = true) => ({
  summary: '双维度审查',
  approved,
  standards: {
    report: '未发现明确规范违规。\n判断性气味：0。',
    summary: '规范符合',
    findings: [],
  },
  spec: {
    report: approved
      ? '未发现规格偏差。'
      : '**[P1] 尚缺验收行为。**\nissue #1 要求保留草稿；feature.txt:12 尚未实现。建议补齐行为及回归。',
    summary: '需求符合',
    findings: approved
      ? []
      : [
          {
            finding: '尚缺验收行为',
            evidence: ['issue #1 验收条件'],
            blocking: true,
          },
        ],
  },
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
          /Spawn the Standards and Spec sub-agents in parallel/,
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
await test('fast 非布尔值在启动前拒绝', (t) => {
  const f = setup(t, []);
  for (const value of [null, 'true', 1, {}, []]) {
    for (const values of [
      { defaults: { fast: value } },
      { roles: { builder: { fast: value } } },
    ]) {
      config(f, values);
      const run = f.run('scout', '不应执行');
      assert.equal(run.code, 2, run.stderr);
      assert.match(run.stderr, /fast 必须是布尔值/);
    }
  }
  assert.equal(readFileSync(f.trace, 'utf8'), '');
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
  for (const value of [null, 'false', 0, {}, []]) {
    for (const values of [
      { defaults: { subagents: value }, roles: {} },
      { defaults: {}, roles: { scout: { subagents: value } } },
    ]) {
      config(f, values);
      const run = f.run('scout', '不应执行');
      assert.equal(run.code, 2, run.stderr);
      assert.match(run.stderr, /subagents 必须是布尔值/);
    }
  }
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
    /Spawn the Standards|\{\{review_execution\}\}/,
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
await test('web 保留子 agent 生命周期状态及图像生成失败摘要', async (t) => {
  const f = setup(t, [
    {
      role: 'planner',
      output: { summary: '完成', issue },
      notifications: [
        ...[
          'started',
          'interacted',
          'interrupted',
          'completed',
          'completed',
        ].map((kind) => ({
          method: 'item/completed',
          params: {
            item: {
              type: 'subAgentActivity',
              id: 'lifecycle',
              agentThreadId: 'child',
              agentPath: '/root/research',
              kind,
            },
          },
        })),
        {
          method: 'item/completed',
          params: {
            item: {
              type: 'imageGeneration',
              id: 'image',
              status: 'failed',
              revisedPrompt: '绘制活动图',
              result: '',
              failure: { message: '生成失败' },
            },
          },
        },
      ],
    },
  ]);
  const run = f.run('plan', '可见协作状态');
  assert.equal(run.code, 0, run.stderr);
  const web = await startWeb(t, f);
  const events = array(
    (await web.get(`/api/runs/${String(run.data.runId)}/events`)).data.events,
  ).map(object);
  assert.equal(events.length, 5);
  assert.deepEqual(
    events
      .slice(0, 4)
      .map((e) => [e.kind, e.status, object(e.details).agentThreadId]),
    [
      ['collaboration', 'started', 'child'],
      ['collaboration', 'interacted', 'child'],
      ['collaboration', 'interrupted', 'child'],
      ['collaboration', 'completed', 'child'],
    ],
  );
  assert.equal(events[4]?.inputSummary, '绘制活动图');
  assert.match(String(events[4]?.resultSummary), /生成失败/);
});
await test('web 事件隔离格式纠正 turn、恢复尝试和业务轮次，离线恢复后可增量查询', async (t) => {
  const notifications = [
    {
      method: 'item/completed',
      params: {
        item: {
          id: 'same',
          type: 'commandExecution',
          command: 'pwd',
          status: 'completed',
          aggregatedOutput: 'ok',
        },
      },
    },
  ];
  const f = setup(t, [
    {
      role: 'builder',
      output: builder('中断', '中断'),
      failAfterReply: true,
      notifications,
    },
    {
      role: 'builder',
      replies: [{ invalid: true }, builder('恢复', '恢复提交')],
      writes: { 'feature.txt': '实现' },
      notifications,
    },
    { role: 'reviewer', output: review(false), notifications },
    {
      role: 'builder',
      output: builder('修复', '修复提交'),
      writes: { 'feature.txt': '修复' },
      notifications,
    },
    { role: 'reviewer', output: review(), notifications },
  ]);
  const first = f.run('build', '事件关联');
  assert.equal(first.code, 1);
  const web = await startWeb(t, f),
    path = `/api/runs/${String(first.data.runId)}/events`;
  const before = (await web.get(path)).data;
  assert.equal(array(before.events).length, 1);
  web.child.kill('SIGTERM');
  await web.ended;
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  const restarted = await startWeb(t, f);
  const all = array((await restarted.get(path)).data.events).map(object);
  assert.equal(all.length, 6);
  assert.deepEqual(
    all.map((e) => [e.stage, e.round, e.attempt, e.turnId]),
    [
      ['builder', 0, 1, '1'],
      ['builder', 0, 2, '1'],
      ['builder', 0, 2, '2'],
      ['reviewer', 0, 1, '1'],
      ['builder', 1, 1, '1'],
      ['reviewer', 1, 1, '1'],
    ],
  );
  assert.notEqual(all[0]?.executionId, all[1]?.executionId);
  assert.equal(all[1]?.attemptId, all[2]?.attemptId);
  const detail = (await restarted.get(`/api/runs/${String(first.data.runId)}`))
    .data;
  assert.equal(array(detail.executions).length, 2);
  const executions = array(detail.executions).map(object);
  assert.deepEqual(
    executions.map((e) => e.status),
    ['interrupted', 'completed'],
  );
  for (const stage of array(detail.stages).map(object)) {
    for (const attempt of array(stage.attempts).map(object)) {
      const response = await restarted.get(
        `/api/runs/${String(first.data.runId)}/attempts/${String(attempt.id)}`,
      );
      assert.equal(response.status, 200);
      assert.equal(response.data.runId, first.data.runId);
      assert.equal(object(response.data.stage).id, stage.id);
      assert.equal(object(response.data.stage).round, stage.round);
      assert.deepEqual(response.data.attempt, attempt);
      assert.deepEqual(
        response.data.execution,
        executions.find((e) => e.id === attempt.executionId),
      );
      assert.equal(object(response.data.reviewBase).sha, f.base);
      if (stage.key === 'builder') {
        const record = object(attempt.result);
        assert.equal(record.role, 'builder');
        if (stage.round === 0) assert.match(String(record.input), /事件关联/);
        assert.match(String(record.instructions), /SOFA 的 builder/);
        assert.equal(record.threadId, 'thread');
        assert.equal(record.usage, null);
        assert.ok(record.actual);
        assert.ok(record.settings);
        if (attempt.status === 'interrupted') {
          assert.match(String(record.error), /Codex turn 未完成/);
          assert.match(String(object(array(record.turns)[0]).reply), /中断/);
          assert.equal(record.result, null);
        }
        if (attempt.attempt === 2) {
          const turns = array(record.turns).map(object);
          assert.equal(turns.length, 2);
          assert.ok(turns[0]?.validationError);
          assert.equal(turns[1]?.validationError, null);
          assert.equal(object(record.result).commitMessage, '恢复提交');
        }
      }
      if (stage.key === 'quality') {
        const checks = array(object(attempt.result).checks).map(object);
        assert.equal(object(checks[0]?.result).exitCode, 0);
        assert.equal(object(checks[0]?.command).command, process.execPath);
      }
      if (stage.key === 'reviewer') {
        const result = object(object(attempt.result).result);
        assert.equal(result.approved, stage.round === 1);
        assert.ok(result.standards);
        assert.ok(result.spec);
      }
      if (stage.key === 'implementation-commit')
        assert.match(String(object(attempt.result).commit), /^[0-9a-f]{40}$/);
    }
  }
  assert.equal(
    (
      await restarted.get(
        `/api/runs/${String(first.data.runId)}/attempts/missing`,
      )
    ).status,
    404,
  );
  assert.equal((await restarted.get(`${path}?attemptId=missing`)).status, 404);
  for (const event of all) {
    const stage = array(detail.stages)
      .map(object)
      .find((s) => s.id === event.stageId)!;
    assert.equal(stage.key, event.stage);
    assert.equal(stage.round, event.round);
    const attempt = array(stage.attempts)
      .map(object)
      .find((a) => a.id === event.attemptId)!;
    assert.equal(attempt.executionId, event.executionId);
    assert.equal(attempt.attempt, event.attempt);
  }
  assert.deepEqual(
    (await restarted.get(`${path}?after=${String(before.nextCursor)}`)).data
      .events,
    all.slice(1),
  );
  assert.deepEqual(
    (await restarted.get(`${path}?attemptId=${String(all[1]?.attemptId)}`)).data
      .events,
    all.slice(1, 3),
  );
  assert.equal(
    array(
      object(array((await restarted.get('/api/runs')).data.runs)[0])
        .recentTools,
    ).length,
    3,
  );
});
await test('web 事件跨页连续读取，子 agent 和失败工具保留实际信息，未知通知不影响执行', async (t) => {
  const notices = [
    {
      method: 'item/started',
      params: {
        item: {
          id: 'spawn',
          type: 'collabAgentToolCall',
          tool: 'spawnAgent',
          prompt: '调查问题',
          receiverThreadIds: ['child'],
        },
      },
    },
    {
      method: 'item/completed',
      params: {
        item: {
          id: 'spawn',
          type: 'collabAgentToolCall',
          tool: 'spawnAgent',
          agentsStates: {
            child: { status: 'completed', message: '已找到原因' },
          },
        },
      },
    },
    {
      method: 'item/completed',
      params: {
        threadId: 'child',
        item: {
          id: 'tool',
          type: 'mcpToolCall',
          tool: 'lookup',
          arguments: { query: '原因' },
          status: 'failed',
          error: { message: '查询失败' },
        },
      },
    },
    {
      method: 'item/completed',
      params: {
        item: {
          id: 'tool',
          type: 'dynamicToolCall',
          tool: 'lookup',
          arguments: {},
          contentItems: [],
          status: 'completed',
        },
      },
    },
    { method: 'unknown/future', params: { evidence: '保留未知原始通知' } },
    { method: 'item/completed', params: { item: null } },
  ];
  const f = setup(t, [
    {
      role: 'planner',
      output: { summary: '已发布', issue },
      notifications: notices,
    },
  ]);
  const run = f.run('plan', '协作事件');
  assert.equal(run.code, 0, run.stderr);
  const web = await startWeb(t, f),
    path = `/api/runs/${String(run.data.runId)}/events`;
  let cursor = 0;
  const events: Record<string, unknown>[] = [];
  for (let i = 0; i < 4; i++) {
    const page = await web.get(`${path}?limit=1&after=${cursor}`);
    assert.equal(page.status, 200);
    assert.equal(array(page.data.events).length, 1);
    assert.equal(page.data.hasMore, i < 3);
    assert.deepEqual(
      (await web.get(`${path}?limit=1&after=${cursor}`)).data,
      page.data,
    );
    events.push(object(array(page.data.events)[0]));
    cursor = Number(page.data.nextCursor);
  }
  assert.deepEqual((await web.get(`${path}?after=${cursor}`)).data.events, []);
  assert.deepEqual(
    events.map((e) => [e.kind, e.phase, e.threadId, e.status]),
    [
      ['collaboration', 'started', 'thread', null],
      ['collaboration', 'completed', 'thread', null],
      ['tool', 'completed', 'child', 'failed'],
      ['tool', 'completed', 'thread', 'completed'],
    ],
  );
  assert.equal(events[1]?.inputSummary, '调查问题');
  assert.match(String(events[1]?.resultSummary), /已找到原因/);
  assert.equal(events[2]?.startedAt, null);
  assert.match(String(events[2]?.resultSummary), /查询失败/);
  assert.equal(new Set(events.map((e) => e.attemptId)).size, 1);
  for (const query of [
    'after=-1',
    'after=1.5',
    'after=',
    'after=9007199254740992',
    'limit=0',
    'limit=101',
    'limit=1&limit=2',
    'unused=1',
    'attemptId=',
  ])
    assert.equal((await web.get(`${path}?${query}`)).status, 400);
  assert.equal((await web.get('/api/runs/missing/events')).status, 404);
  const detail = f.run('show', String(run.data.runId)).data;
  const commands = array(
    object(array(object(array(detail.stages)[0]).attempts)[0]).commands,
  ).map(object);
  const protocol = commands.find((c) => array(c.args).includes('app-server'))!;
  assert.match(
    readFileSync(String(protocol.stdout), 'utf8'),
    /保留未知原始通知/,
  );
});
await test('交付工作流在建库前拒绝暂存、未暂存、删除及未跟踪改动', (t) => {
  for (const dirty of ['modified', 'staged', 'deleted', 'untracked']) {
    const f = setup(t, []);
    if (dirty === 'deleted') rmSync(join(f.checkout, 'README.md'));
    else if (dirty === 'untracked')
      writeFileSync(join(f.checkout, '未跟踪文件.txt'), '待处理');
    else writeFileSync(join(f.checkout, 'README.md'), '已有修改');
    if (dirty === 'staged') f.git('add', 'README.md');
    const status = f.git('status', '--porcelain');
    const result = f.run('build', '实施任务');
    assert.equal(result.code, 2, `build/${dirty}: ${result.stderr}`);
    assert.match(result.stderr, /工作区不不干净/);
    assert.equal(existsSync(join(f.home, '.sofa', 'sofa.db')), false);
    assert.equal(existsSync(join(f.home, '.sofa', 'runs')), false);
    assert.equal(readFileSync(f.trace, 'utf8'), '');
    assert.equal(f.git('status', '--porcelain'), status);
    assert.equal(f.git('rev-parse', 'HEAD'), f.base);
  }

});
await test('已有数据库时脏工作区不新增运行记录，全部变化提交仍遵守保护清单', (t) => {
  const f = setup(t, [{ role: 'builder', output: builder('实现', '实现') }]);
  config(f, {
    protectedPaths: ['protected.txt'],
    quality: [
      {
        name: '修改保护文件',
        command: process.execPath,
        args: [
          '-e',
          "require('node:fs').writeFileSync('protected.txt', '变化')",
        ],
      },
    ],
  });
  // 从仓库子目录执行，Git 根目录路径仍须映射到当前 checkout 的保护清单。
  const nested = join(f.checkout, '子 目录');
  mkdirSync(nested);
  writeFileSync(
    join(nested, 'sofa.json'),
    readFileSync(join(f.checkout, 'sofa.json')),
  );
  writeFileSync(join(nested, 'protected.txt'), '原始内容');
  f.git('add', '.');
  f.git('commit', '-qm', '准备子目录工作区');
  const run = f.run('build', '实施任务', '--cwd', nested);
  assert.equal(run.data.status, 'interrupted');
  assert.match(String(run.data.error), /提交路径无效或受保护：protected.txt/);
  assert.equal(f.git('diff', '--cached', '--name-only'), '');
  const before = f.run('runs').raw;
  const rejected = f.run('build', '再次实施', '--cwd', nested);
  assert.equal(rejected.code, 2, rejected.stderr);
  assert.match(rejected.stderr, /工作区不不干净/);
  assert.deepEqual(f.run('runs').raw, before);
});
await test('提交通过 Git 发现全部增删改名及检查产物，保留特殊文件名和提交消息', (t) => {
  const message = '实现功能及文档调整\n\n包含检查生成的产物';
  const renamed = '新 文档\n说明.md';
  const generated = '-生成 文件.txt';
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现' },
      output: builder('实现', message),
    },
    { role: 'reviewer', output: review() },
  ]);
  writeFileSync(join(f.checkout, '旧文件.txt'), '删除');
  f.git('add', '旧文件.txt');
  f.git('commit', '-qm', '准备删除场景');
  config(f, {
    quality: [
      {
        name: '生成产物并调整文档',
        command: process.execPath,
        args: [
          '-e',
          `const fs = require('node:fs'); fs.renameSync('README.md', ${JSON.stringify(renamed)}); fs.rmSync('旧文件.txt'); fs.writeFileSync(${JSON.stringify(generated)}, '产物');`,
        ],
      },
    ],
  });
  const result = f.run('build', '实施功能');
  assert.equal(result.code, 0, result.stderr);
  assert.equal(f.git('status', '--porcelain'), '');
  assert.equal(f.git('log', '-1', '--format=%B'), message);
  assert.equal(f.git('show', `HEAD:${renamed}`), '初始文档');
  assert.equal(f.git('show', `HEAD:${generated}`), '产物');
  assert.equal(f.git('ls-files', 'README.md', '旧文件.txt'), '');
  const commit = object(
    object(array(object(result.data.result).commits)[0]).result,
  );
  assert.deepEqual(
    array(commit.files).sort(),
    ['README.md', 'feature.txt', '旧文件.txt', renamed, generated].sort(),
  );
});
await test('build 使用 builder 消息提交实现与相关文档，固定基准审查通过即完成', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现\n', 'README.md': '使用新功能\n' },
      output: builder('实现功能', '实现：新增功能'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '实现：新增功能',
      output: review(),
    },
  ]);
  const result = f.run('build', `实施 ${issue.url}`);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.data.acceptance, 'passed');
  assert.equal(object(result.data.result).reviewBase, f.base);
  assert.equal(result.data.status, 'completed');
  assert.equal(f.git('log', '-1', '--format=%s'), '实现：新增功能');
  assert.equal(f.git('show', 'HEAD:README.md'), '使用新功能');
  assert.equal(f.git('status', '--porcelain'), '');
  const trace = readFileSync(f.trace, 'utf8');
  assert.match(trace, new RegExp(`git diff ${f.base}\\.\\.\\.HEAD`));
  assert.match(trace, /Implement the work described/);
  assert.match(trace, /同时更新相关项目文档/);
  assert.match(trace, /smell baseline/);
  assert.match(trace, /Standards/);
  assert.match(trace, /Spec/);
  const detail = f.run('show', String(result.data.runId));
  assert.deepEqual(
    array(detail.data.stages)
      .map((v) => object(v).key)
      .sort(),
    [
      'review-base',
      'builder',
      'quality',
      'implementation-commit',
      'reviewer',
      'acceptance',
    ].sort(),
  );
});
await test('交付仅将本轮检查日志路径交给 reviewer，恢复沿用原检查证据', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('实现', '实现提交') },
    { role: 'reviewer', fail: true },
    { role: 'reviewer', output: review() },
  ]);
  config(f, {
    quality: [
      {
        name: '自定义协议检查',
        command: process.execPath,
        args: [
          '-e',
          'console.log("custom-output"); console.error("custom-warning"); process.exit(7)',
        ],
        passWhen:
          'result.exitCode === 7 && stdout.includes("custom-output")',
      },
      {
        name: '任意脚本检查',
        command: process.execPath,
        args: ['-e', 'console.log("script-output")'],
      },
    ],
  });
  const first = f.run('build', `实施 ${issue.url}`);
  assert.equal(first.data.status, 'interrupted');
  const before = f.run('show', String(first.data.runId)).data;
  const quality = object(stages(before, 'quality')[0]?.result);
  const checks = array(quality.checks).map(object);
  const input = String(object(stages(before, 'reviewer')[0]?.result).input);
  assert.equal(quality.passed, true);
  assert.equal(checks.length, 2);
  const paths = checks.flatMap((check) => [check.stdout, check.stderr]);
  assert.equal(
    input.slice(input.indexOf('本轮 quality 日志：')),
    [
      '本轮 quality 日志：',
      ...paths.map((path) => `- ${String(path)}`),
    ].join('\n'),
  );
  for (const [index, check] of checks.entries()) {
    for (const stream of ['stdout', 'stderr']) {
      const path = String(check[stream]);
      assert.equal(path, resolve(path));
      assert.ok(path.startsWith(`${String(first.data.logs)}/`));
      assert.ok(input.includes(path));
      assert.equal(
        readFileSync(path, 'utf8'),
        stream === 'stdout'
          ? index === 0
            ? 'custom-output\n'
            : 'script-output\n'
          : index === 0
            ? 'custom-warning\n'
            : '',
      );
    }
  }
  config(f, {
    quality: [
      {
        name: '恢复时的新配置不应执行',
        command: process.execPath,
        args: ['-e', 'process.exit(1)'],
      },
    ],
  });
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  const after = f.run('show', String(first.data.runId)).data;
  assert.deepEqual(stages(after, 'quality')[0]?.result, quality);
  assert.equal(array(stages(after, 'quality')[0]?.attempts).length, 1);
  const reviewer = object(stages(after, 'reviewer')[0]?.result);
  assert.ok(String(reviewer.input).startsWith(input));
  assert.doesNotMatch(String(reviewer.input), /恢复时的新配置不应执行/);
  assert.match(
    String(reviewer.instructions),
    /Include these paths in both review briefs/,
  );

});
function config(f: ReturnType<typeof setup>, values: Record<string, unknown>) {
  const path = join(f.checkout, 'sofa.json');
  writeFileSync(
    path,
    JSON.stringify({
      ...object(JSON.parse(readFileSync(path, 'utf8')) as unknown),
      ...values,
    }),
  );
  // 首次运行前的配置属于干净基线；恢复期间的配置改动保留在现场。
  if (!existsSync(join(f.home, '.sofa', 'sofa.db'))) {
    f.git('add', 'sofa.json');
    f.git('commit', '--amend', '--no-edit', '-q');
    f.base = f.git('rev-parse', 'HEAD');
  }
}
function stages(detail: Record<string, unknown>, key: string) {
  return array(detail.stages)
    .map(object)
    .filter((stage) => stage.key === key);
}
await test('检查失败不提交或审查；下一轮提交包括失败轮次遗留文件，审查拒绝共享额度', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      threadId: 'builder-session',
      writes: { 'first.txt': '保留' },
      output: builder('第一轮', '不应提交'),
    },
    {
      role: 'builder',
      threadId: 'builder-session',
      writes: { 'second.txt': '修复' },
      output: builder('修复检查', '检查修复提交'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '检查修复提交',
      output: review(false),
    },
    {
      role: 'builder',
      threadId: 'builder-session',
      writes: { 'second.txt': '再次修复' },
      output: builder('修复审查', '审查修复提交'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '审查修复提交',
      output: review(false),
    },
  ]);
  config(f, {
    defaults: { fast: true },
    roles: { reviewer: { fast: false } },
    quality: [
      {
        name: '首轮失败',
        command: process.execPath,
        args: [
          '-e',
          "process.exit(require('node:fs').existsSync('second.txt') ? 0 : 1)",
        ],
      },
      {
        name: '后续检查仍执行',
        command: process.execPath,
        args: ['-e', "require('node:fs').appendFileSync('check-count', 'x')"],
      },
    ],
  });
  const result = f.run('build', `实施 ${issue.url}`);
  assert.equal(result.code, 1, result.stderr);
  assert.equal(result.data.status, 'completed');
  assert.equal(result.data.acceptance, 'failed');
  assert.equal(readFileSync(join(f.checkout, 'check-count'), 'utf8'), 'xxx');
  assert.equal(f.git('show', 'HEAD~1:first.txt'), '保留');
  const calls = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .filter((entry) => entry.method);
  assert.deepEqual(
    calls.map((entry) => [entry.role, entry.method, entry.threadId]),
    [
      ['builder', 'thread/start', undefined],
      ['builder', 'thread/resume', 'builder-session'],
      ['reviewer', 'thread/start', undefined],
      ['builder', 'thread/resume', 'builder-session'],
      ['reviewer', 'thread/start', undefined],
    ],
  );
  assert.deepEqual(
    calls.map((entry) => entry.serviceTier),
    ['fast', 'fast', 'default', 'fast', 'default'],
  );
  const detail = f.run('show', String(result.data.runId)).data;
  assert.deepEqual(
    stages(detail, 'implementation-commit').map((v) => v.round),
    [1, 2],
  );
  assert.deepEqual(
    stages(detail, 'reviewer').map((v) => v.round),
    [1, 2],
  );
  assert.equal(stages(detail, 'quality').length, 3);
  for (const stage of stages(detail, 'reviewer')) {
    const input = String(object(stage.result).input);
    assert.match(input, new RegExp(f.base));
    for (const quality of stages(detail, 'quality')) {
      for (const check of array(object(quality.result).checks).map(object)) {
        assert.equal(
          input.includes(String(check.stdout)),
          quality.round === stage.round,
        );
        assert.equal(
          input.includes(String(check.stderr)),
          quality.round === stage.round,
        );
      }
    }
  }
  config(f, { maxRepairRounds: 9 });
  assert.equal(f.run('resume', String(result.data.runId)).code, 2);
});
await test('提交失败恢复复用 builder 消息和检查，通过后才调用 reviewer', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现' },
      output: builder('实现', '保存的提交消息'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '保存的提交消息',
      output: review(),
    },
  ]);
  const hook = join(f.checkout, '.git/hooks/pre-commit');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const first = f.run('build', `实施 ${issue.url}`);
  assert.equal(first.data.status, 'interrupted');
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
  rmSync(hook);
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  const detail = f.run('show', String(first.data.runId)).data;
  assert.equal(array(stages(detail, 'builder')[0]?.attempts).length, 1);
  assert.equal(array(stages(detail, 'quality')[0]?.attempts).length, 1);
  assert.equal(
    array(stages(detail, 'implementation-commit')[0]?.attempts).length,
    2,
  );
  assert.equal(object(resumed.data.result).reviewBase, f.base);
});
await test('实现提交后 reviewer 中断，恢复保留最初基准并使用当前角色配置', async (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现' },
      output: builder('实现', '实现提交'),
    },
    { role: 'reviewer', fail: true },
    { role: 'reviewer', expectedHeadMessage: '实现提交', output: review() },
  ]);
  const first = f.run('build', `实施 ${issue.url}`);
  assert.equal(first.data.status, 'interrupted');
  const head = f.git('rev-parse', 'HEAD');
  assert.notEqual(head, f.base);
  writeFileSync(join(f.checkout, 'review-prompt.md'), '本次恢复的新提示词');
  config(f, {
    roles: {
      reviewer: {
        promptFile: 'review-prompt.md',
        model: 'test-model',
        subagents: false,
        reasoningEffort: 'high',
      },
    },
  });
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(object(resumed.data.result).reviewBase, f.base);
  assert.equal(f.git('rev-parse', 'HEAD'), head);
  const { retro, ...detail } = f.run('show', String(first.data.runId)).data;
  assert.deepEqual(retro, { status: 'none', state: null, report: null });
  const web = await startWeb(t, f);
  const path = `/api/runs/${String(first.data.runId)}`;
  assert.deepEqual((await web.get(path)).data, detail);
  const executions = array(detail.executions).map(object);
  for (const stage of array(detail.stages).map(object)) {
    const attempts = array(stage.attempts).map(object);
    if (
      stage.key === 'builder' ||
      stage.key === 'quality' ||
      stage.key === 'implementation-commit'
    ) {
      assert.equal(attempts.length, 1);
      assert.equal(attempts[0]?.executionId, executions[0]?.id);
    }
    if (stage.key !== 'reviewer') continue;
    for (const [index, attempt] of attempts.entries()) {
      const response = await web.get(`${path}/attempts/${String(attempt.id)}`);
      assert.equal(response.status, 200);
      assert.equal(object(response.data.execution).id, executions[index]?.id);
      const record = object(object(response.data.attempt).result);
      if (index === 0) {
        assert.ok(record.error);
        assert.equal(object(record.settings).subagents, true);
        assert.doesNotMatch(String(record.instructions), /本次恢复的新提示词/);
      } else {
        assert.equal(object(record.settings).model, 'test-model');
        assert.equal(object(record.settings).subagents, false);
        assert.equal(object(record.settings).reasoningEffort, 'high');
        assert.match(String(record.instructions), /本次恢复的新提示词/);
        assert.equal(object(record.result).approved, true);
      }
    }
  }
  const stage = stages(detail, 'reviewer')[0];
  assert.equal(array(stage?.attempts).length, 2);
  assert.match(
    String(object(stage?.result).instructions),
    /本次恢复的新提示词/,
  );
  assert.equal(
    array(stages(detail, 'implementation-commit')[0]?.attempts).length,
    1,
  );
});
await test('builder 缺少提交消息及 reviewer 阻塞却批准时在同会话纠正', (t) => {
  const invalidReview = review(false);
  invalidReview.approved = true;
  const suggestion = review();
  suggestion.spec.findings = [
    { finding: '建议改善命名', evidence: ['feature.txt'], blocking: false },
  ];
  const f = setup(t, [
    {
      role: 'builder',
      replies: [
        {
          summary: '缺消息',
          scopeExtensions: [],
          remainingIssues: [],
        },
        builder('完整结果', '无需变动'),
      ],
    },
    { role: 'reviewer', replies: [invalidReview, suggestion] },
  ]);
  const result = f.run('build', `实施 ${issue.url}`);
  assert.equal(result.code, 0, result.stderr);
  const detail = f.run('show', String(result.data.runId)).data;
  for (const name of ['builder', 'reviewer']) {
    const record = object(stages(detail, name)[0]?.result);
    assert.equal(array(record.turns).length, 2);
    assert.equal(record.threadId, 'thread');
  }
});
await test('reviewer 缺少报告原文时纠正，旧审查结果仍可恢复为可读报告', async (t) => {
  const completed = review(false);
  const missingStandards = {
    ...completed,
    standards: { summary: completed.standards.summary, findings: [] },
  };
  const missingSpec = { ...completed, spec: { ...completed.spec, report: '' } };
  const f = setup(
    t,
    [
      { role: 'builder', output: builder('已有实现', '无需改动') },
      { role: 'reviewer', replies: [missingStandards, missingSpec, completed] },
    ],
    0,
  );
  const result = f.run('build', '检查审查报告传递');
  assert.equal(result.data.status, 'completed');
  const detail = f.run('show', String(result.data.runId)).data;
  const record = object(stages(detail, 'reviewer')[0]?.result);
  const turns = array(record.turns).map(object);
  assert.equal(turns.length, 3);
  assert.match(String(turns[0]?.validationError), /standards.report/);
  assert.match(String(turns[1]?.validationError), /spec.report/);
  assert.equal(
    object(object(record.result).spec).report,
    completed.spec.report,
  );
  const { savedAgent } = await import('../dist/modules/execution/saved.js');
  const historical = savedAgent(
    {
      ...record,
      result: {
        ...object(record.result),
        standards: { summary: completed.standards.summary, findings: [] },
        spec: {
          summary: completed.spec.summary,
          findings: completed.spec.findings,
        },
      },
    },
    'reviewer',
  );
  const saved = historical.result;
  assert.ok(saved?.role === 'reviewer');
  assert.equal(saved.standards.report, '规范符合');
  assert.equal(
    saved.spec.report,
    '需求符合\n\n尚缺验收行为\nissue #1 验收条件',
  );
});
await test('发布得到 issue 后保护核查失败，保留结果并恢复已有用户内容', (t) => {
  const f = setup(t, [
    {
      role: 'planner',
      replies: [
        { summary: '发布部分完成', issue },
        { summary: '发布部分完成', issue },
      ],
      writes: { 'protected.txt': '违规修改' },
    },
  ]);
  writeFileSync(join(f.checkout, 'protected.txt'), '已有用户内容');
  config(f, { protectedPaths: ['protected.txt'] });
  const result = f.run('plan', '为 example/project 规划');
  assert.equal(result.data.status, 'interrupted');
  assert.equal(
    readFileSync(join(f.checkout, 'protected.txt'), 'utf8'),
    '已有用户内容',
  );
  const detail = f.run('show', String(result.data.runId)).data;
  const record = object(stages(detail, 'planner')[0]?.result);
  assert.deepEqual(object(record.result).issue, issue);
  assert.match(String(record.error), /保护/);
  assert.ok(array(f.run('logs', String(result.data.runId)).raw).length);
});
await test('scout 与 quality 独立入口仍可执行及查询', (t) => {
  const f = setup(t, [
    {
      role: 'scout',
      output: {
        summary: '调查',
        findings: [{ finding: '已存在功能', evidence: ['README.md'] }],
      },
    },
  ]);
  const scout = f.run('scout', '调查当前实现');
  assert.equal(scout.code, 0, scout.stderr);
  const quality = f.run('quality');
  assert.equal(quality.code, 0, quality.stderr);
  assert.equal(quality.data.acceptance, 'unknown');
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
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
  const configured = f.run('quality');
  assert.equal(configured.code, 2);
  assert.match(configured.stderr, /roles.documenter 是未知字段/);
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
});
await test('进入修复轮次后中断，降低上限仍完成该轮且沿用审查基准', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('初次实现', '初次提交') },
    { role: 'reviewer', output: review(false) },
    { role: 'builder', fail: true },
    { role: 'builder', output: builder('完成已进入的修复', '修复提交') },
    { role: 'reviewer', output: review() },
  ]);
  const first = f.run('build', `实施 ${issue.url}`);
  assert.equal(first.data.status, 'interrupted');
  config(f, { maxRepairRounds: 0 });
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(object(resumed.data.result).reviewBase, f.base);
  const detail = f.run('show', String(first.data.runId)).data;
  assert.deepEqual(
    stages(detail, 'builder').map((v) => v.round),
    [0, 1],
  );
  assert.equal(array(stages(detail, 'builder')[1]?.attempts).length, 2);
  const calls = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .filter((entry) => entry.role === 'builder' && entry.method);
  assert.deepEqual(
    calls.map((entry) => entry.method),
    ['thread/start', 'thread/resume', 'thread/start'],
  );
});
await test('发布阶段的协议失败保留可取得的 issue 原始输出及错误', (t) => {
  const f = setup(t, [
    {
      role: 'planner',
      failAfterReply: true,
      output: { summary: '已发布但后续操作失败', issue },
    },
  ]);
  const result = f.run('plan', '为 example/project 规划');
  assert.equal(result.data.status, 'interrupted');
  assert.match(String(result.data.error), /turn 未完成/);
  const logs = array(f.run('logs', String(result.data.runId)).raw).map(object);
  assert.ok(
    logs.some((log) =>
      readFileSync(String(log.stdout), 'utf8').includes(issue.url),
    ),
  );
});
await test(
  '同 checkout 互斥且 SIGTERM 取消释放锁，原 run 可以恢复',
  { timeout: 15000 },
  async (t) => {
    const f = setup(t, []);
    config(f, {
      quality: [
        {
          name: '长检查',
          command: process.execPath,
          args: ['-e', 'setInterval(() => {}, 1000)'],
        },
      ],
    });
    const child = spawn(process.execPath, [cli, 'quality'], {
      cwd: f.checkout,
      env: f.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const ended = once(child, 'exit');
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        await ended;
      }
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    await new Promise<void>((resolve, reject) => {
      let progress = '';
      child.once('error', reject);
      child.stderr.on('data', (chunk: Buffer) => {
        progress += chunk.toString();
        if (progress.includes('检查 长检查')) resolve();
      });
    });
    const competing = f.run('quality');
    assert.equal(competing.code, 1);
    assert.match(competing.stderr, /checkout 正被使用/);
    child.kill('SIGTERM');
    await ended;
    assert.equal(child.exitCode, 143);
    const first = object(JSON.parse(output) as unknown);
    config(f, {
      quality: [
        {
          name: '恢复检查',
          command: process.execPath,
          args: ['-e', 'process.exit(0)'],
        },
      ],
    });
    const resumed = f.run('resume', String(first.runId));
    assert.equal(resumed.code, 0, resumed.stderr);
  },
);

async function startWeb(
  t: { after(fn: () => Promise<void>): void },
  f: ReturnType<typeof setup>,
  port = '0',
) {
  const child = spawn(process.execPath, [cli, 'web', '--port', port], {
    cwd: f.checkout,
    env: f.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ended = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGTERM');
    await ended;
  });
  const url = await new Promise<string>((resolve, reject) => {
    let output = '',
      errors = '';
    child.once('error', reject);
    child.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString();
    });
    child.once('exit', () => reject(new Error(`Web 提前结束：${errors}`)));
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes('\n')) {
        try {
          assert.match(
            output,
            /^SOFA Web runs on: http:\/\/127\.0\.0\.1:\d+\n$/,
          );
          resolve(output.trim().slice('SOFA Web runs on: '.length));
        } catch (cause) {
          reject(cause instanceof Error ? cause : new Error(String(cause)));
        }
      }
    });
  });
  async function get(path: string) {
    const response = await fetch(url + path, {
      signal: AbortSignal.timeout(3000),
    });
    const body: unknown = await response.json();
    return { status: response.status, data: object(body) };
  }
  return { child, ended, url, get };
}
await test(
  'web 默认本机监听，通过 HTTP 查询真实运行及基础详情',
  { timeout: 15000 },
  async (t) => {
    const f = setup(t, []);
    const run = f.run('quality');
    assert.equal(run.code, 0, run.stderr);
    const web = await startWeb(t, f);
    assert.match(web.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const list = await web.get('/api/runs');
    assert.equal(list.status, 200);
    assert.equal(list.data.page, 1);
    assert.equal(list.data.pageSize, 10);
    assert.equal(list.data.total, 1);
    const summary = object(array(list.data.runs)[0]);
    assert.equal(summary.id, run.data.runId);
    assert.equal(summary.workflow, 'quality');
    assert.equal(summary.status, 'completed');
    assert.equal(summary.acceptance, 'unknown');
    assert.equal(summary.usage, null);
    assert.deepEqual(summary.stageProgress, {
      total: 1,
      completed: 1,
      running: 0,
      interrupted: 0,
      pending: 0,
    });
    assert.equal(typeof summary.elapsedMs, 'number');
    const detail = await web.get(`/api/runs/${String(run.data.runId)}`);
    assert.equal(detail.status, 200);
    const { retro, ...cliDetail } = f.run('show', String(run.data.runId)).data;
    assert.deepEqual(retro, { status: 'none', state: null, report: null });
    assert.deepEqual(detail.data, cliDetail);
    assert.equal(
      array(object(array(detail.data.stages)[0]).attempts).length,
      1,
    );
    web.child.kill('SIGTERM');
    await web.ended;
    assert.equal(web.child.exitCode, 143);
  },
);

await test(
  'web 超过十条跨 checkout 运行按倒序分页并筛选，拒绝无效查询',
  { timeout: 30000 },
  async (t) => {
    const f = setup(t, []),
      other = setup(t, []);
    const ids: unknown[] = [],
      filtered: unknown[] = [];
    for (let i = 0; i < 12; i++) {
      const run = f.run(
        'quality',
        '--cwd',
        i % 2 === 0 ? f.checkout : other.checkout,
      );
      assert.equal(run.code, 0, run.stderr);
      ids.unshift(run.data.runId);
      if (i % 2 === 0) filtered.unshift(run.data.runId);
    }
    const web = await startWeb(t, f);
    const projects = await web.get('/api/projects');
    assert.equal(projects.status, 200);
    assert.deepEqual(
      projects.data.projects,
      [realpathSync(f.checkout), realpathSync(other.checkout)]
        .sort()
        .map((checkout) => ({ checkout, runCount: 6 })),
    );
    assert.equal((await web.get('/api/projects?page=1')).status, 400);
    const first = await web.get('/api/runs');
    assert.equal(first.data.total, 12);
    assert.deepEqual(
      array(first.data.runs).map((row) => object(row).id),
      ids.slice(0, 10),
    );
    const second = await web.get('/api/runs?page=2');
    assert.deepEqual(
      array(second.data.runs).map((row) => object(row).id),
      ids.slice(10),
    );
    const selected = await web.get(
      `/api/runs?checkout=${encodeURIComponent(realpathSync(f.checkout))}&pageSize=3&page=2`,
    );
    assert.equal(selected.data.total, 6);
    assert.deepEqual(
      array(selected.data.runs).map((row) => object(row).id),
      filtered.slice(3),
    );
    for (const path of [
      '/api/runs?page=3',
      `/api/runs?checkout=${encodeURIComponent(join(f.root, 'deleted'))}`,
    ])
      assert.deepEqual((await web.get(path)).data.runs, []);
    for (const query of [
      'page=0',
      'page=-1',
      'page=1.5',
      'page=2147483648',
      'pageSize=101',
      'pageSize=0',
      'pageSize=',
      'page=1&page=2',
      'checkout=',
      'checkout=relative',
      'checkout=%00',
      'unknown=1',
    ]) {
      const invalid = await web.get(`/api/runs?${query}`);
      assert.equal(invalid.status, 400, query);
      assert.equal(object(invalid.data.error).code, 'invalid_query');
    }
    assert.equal((await web.get('/api/runs/missing')).status, 404);
    assert.equal((await web.get('/api/runs/%XX')).status, 400);
    assert.equal((await web.get('/api/runs/%00')).status, 400);
    assert.equal((await web.get('/api/runs/missing?page=1')).status, 400);
    assert.equal((await web.get('/unknown')).status, 404);
    const mutation = await fetch(web.url + '/api/runs', { method: 'POST' });
    assert.equal(mutation.status, 405);
    assert.equal(mutation.headers.get('allow'), 'GET');
    await mutation.arrayBuffer();
    const occupied = f.run('web', '--port', new URL(web.url).port);
    assert.equal(occupied.code, 1);
    assert.match(occupied.stderr, /EADDRINUSE/);
    for (const port of ['-1', '65536', '1.5'])
      assert.equal(f.run('web', '--port', port).code, 2);
  },
);
function snapshot(directory: string): unknown {
  return [
    directory,
    ...readdirSync(directory, { recursive: true, encoding: 'utf8' }).map(
      (path) => join(directory, path),
    ),
  ]
    .sort()
    .map((path) => {
      const stat = lstatSync(path);
      return {
        path,
        mode: stat.mode,
        mtime: stat.mtimeMs,
        content: stat.isSymbolicLink()
          ? readlinkSync(path)
          : stat.isFile()
            ? createHash('sha256').update(readFileSync(path)).digest('hex')
            : null,
      };
    });
}
await test(
  'web 缺库不创建资料，执行建立数据库后同一服务可查询',
  { timeout: 15000 },
  async (t) => {
    const f = setup(t, []);
    const before = [snapshot(f.home), snapshot(f.checkout)];
    assert.deepEqual(f.run('runs').raw, []);
    assert.equal(f.run('show', 'missing').code, 2);
    assert.equal(f.run('logs', 'missing').code, 2);
    const web = await startWeb(t, f);
    const missing = await web.get('/api/runs');
    assert.equal(missing.status, 503);
    assert.equal(object(missing.data.error).code, 'history_unavailable');
    assert.equal((await web.get('/api/runs/missing')).status, 503);
    assert.deepEqual([snapshot(f.home), snapshot(f.checkout)], before);
    const run = f.run('quality');
    assert.equal(run.code, 0, run.stderr);
    assert.equal((await web.get('/api/runs')).data.total, 1);
  },
);
await test(
  'web 查询和停止保持文件不变，读取与 SQLite 写事务及 CLI 查询并行',
  { timeout: 15000 },
  async (t) => {
    const f = setup(t, []);
    const run = f.run('quality');
    assert.equal(run.code, 0, run.stderr);
    const before = [snapshot(f.home), snapshot(f.checkout)];
    const web = await startWeb(t, f);
    const writer = new DatabaseSync(join(f.home, '.sofa', 'sofa.db'));
    try {
      writer.exec('BEGIN IMMEDIATE');
      const detail = await web.get(`/api/runs/${String(run.data.runId)}`);
      assert.equal(detail.status, 200);
      const path = `/api/runs/${String(run.data.runId)}`;
      const attempt = object(
        array(object(array(detail.data.stages)[0]).attempts)[0],
      );
      assert.equal(
        (await web.get(`${path}/attempts/${String(attempt.id)}`)).status,
        200,
      );
      const command = object(
        array((await web.get(`${path}/logs`)).data.commands)[0],
      );
      assert.equal(
        (await web.get(`${path}/logs?command=${String(command.id)}`)).status,
        200,
      );
      assert.equal(
        (await web.get(`${path}/events?attemptId=${String(attempt.id)}`))
          .status,
        200,
      );
      assert.equal((await web.get('/api/runs')).data.total, 1);
      assert.equal(f.run('show', String(run.data.runId)).code, 0);
      assert.equal(f.run('runs').code, 0);
      writer.exec('ROLLBACK');
    } finally {
      writer.close();
    }
    web.child.kill('SIGTERM');
    await web.ended;
    assert.deepEqual([snapshot(f.home), snapshot(f.checkout)], before);
    // 同一个端口可以重新绑定，且服务停止后工作流仍能执行和保留新运行。
    assert.equal(f.run('quality').code, 0);
    const restarted = await startWeb(t, f, new URL(web.url).port);
    assert.equal((await restarted.get('/api/runs')).data.total, 2);
  },
);

async function startWaitingWorkflow(
  t: { after(fn: () => Promise<void>): void },
  f: ReturnType<typeof setup>,
  args: string[],
) {
  const child = spawn(process.execPath, [cli, ...args], {
    cwd: f.checkout,
    env: f.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ended = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGTERM');
    await ended;
  });
  await new Promise<void>((resolve, reject) => {
    let progress = '';
    child.once('error', reject);
    child.once('exit', () => reject(new Error('运行提前结束')));
    child.stderr.on('data', (chunk: Buffer) => {
      progress += chunk.toString();
      if (progress.includes('检查 等待释放')) resolve();
    });
  });
  return { child, ended };
}
await test(
  'web 独立停止及重启，工作流保持执行并可读取离线期间完成结果',
  { timeout: 15000 },
  async (t) => {
    const f = setup(t, []);
    config(f, {
      quality: [
        {
          name: '等待释放',
          command: process.execPath,
          args: [
            '-e',
            "const fs = require('node:fs'); const timer = setInterval(() => { if (fs.existsSync('release')) { clearInterval(timer); console.log('已完成'); } }, 20)",
          ],
        },
      ],
    });
    const { child, ended } = await startWaitingWorkflow(t, f, ['quality']);
    const web = await startWeb(t, f);
    const active = object(array((await web.get('/api/runs')).data.runs)[0]);
    assert.equal(active.status, 'running');
    assert.equal(active.endedAt, null);
    assert.equal(active.acceptance, 'unknown');
    assert.equal(active.usage, null);
    assert.equal(object(active.stageProgress).running, 1);
    web.child.kill('SIGINT');
    await web.ended;
    assert.equal(web.child.exitCode, 130);
    assert.equal(child.exitCode, null);
    writeFileSync(join(f.checkout, 'release'), '继续');
    await ended;
    assert.equal(child.exitCode, 0);
    const restarted = await startWeb(t, f, new URL(web.url).port);
    const completed = await restarted.get(`/api/runs/${String(active.id)}`);
    assert.equal(completed.data.status, 'completed');
    assert.equal(object(completed.data.result).passed, true);
  },
);
await test(
  'web 分别返回运行状态与实现验收，保存真实用量并保留崩溃后的 running',
  { timeout: 15000 },
  async (t) => {
    const tokenUsage = {
      total: { inputTokens: 12, outputTokens: 8, totalTokens: 20 },
    };
    const f = setup(
      t,
      [
        {
          role: 'scout',
          usage: tokenUsage,
          output: { summary: '调查', findings: [] },
        },
        { role: 'scout', fail: true },
        {
          role: 'builder',
          writes: { 'feature.txt': '实现' },
          output: builder('实现', '实现功能'),
        },
        { role: 'reviewer', output: review(false) },
      ],
      0,
    );
    const scout = f.run('scout', '调查');
    assert.equal(scout.code, 0, scout.stderr);
    const interrupted = f.run('scout', '中断');
    assert.equal(interrupted.code, 1);
    const rejected = f.run('build', '实现功能');
    assert.equal(rejected.code, 1);
    config(f, {
      quality: [
        {
          name: '模拟宿主崩溃',
          command: process.execPath,
          args: ['-e', "process.kill(process.ppid, 'SIGKILL')"],
        },
      ],
    });
    const crashed = f.run('quality');
    assert.equal(crashed.code, null);
    const web = await startWeb(t, f);
    const list = array((await web.get('/api/runs')).data.runs).map(object);
    assert.deepEqual(
      list.map((row) => [row.status, row.acceptance]),
      [
        ['running', 'unknown'],
        ['completed', 'failed'],
        ['interrupted', 'unknown'],
        ['completed', 'unknown'],
      ],
    );
    const detail = await web.get(`/api/runs/${String(scout.data.runId)}`);
    assert.deepEqual(detail.data.usage, tokenUsage);
    assert.deepEqual(list.at(-1)?.usage, tokenUsage);
    for (const row of list) {
      const observed = await web.get(`/api/runs/${String(row.id)}`);
      assert.equal(observed.data.status, row.status);
      assert.equal(observed.data.acceptance, row.acceptance);
      assert.equal(array(observed.data.executions).length, 1);
      assert.ok(array(observed.data.stages).length > 0);
    }
  },
);

await test(
  'web 空运行库返回空分页，未知运行可诊断且不产生写入',
  { timeout: 15000 },
  async (t) => {
    const f = setup(t, []);
    config(f, { quality: [] });
    assert.equal(f.run('quality').code, 2);
    const before = [snapshot(f.home), snapshot(f.checkout)];
    const web = await startWeb(t, f);
    assert.deepEqual((await web.get('/api/projects')).data.projects, []);
    const empty = await web.get('/api/runs');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.data, { page: 1, pageSize: 10, total: 0, runs: [] });
    assert.equal((await web.get('/api/runs/missing')).status, 404);
    web.child.kill('SIGTERM');
    await web.ended;
    assert.deepEqual([snapshot(f.home), snapshot(f.checkout)], before);
  },
);

await test(
  'web 运行与恢复期间读取最新角色用量，并保留各次尝试归属',
  { timeout: 15000 },
  async (t) => {
    const firstUsage = { total: { totalTokens: 10 } },
      currentUsage = { total: { totalTokens: 25 } };
    const f = setup(t, [
      {
        role: 'builder',
        usage: firstUsage,
        failAfterReply: true,
        writes: { 'feature.txt': '中断' },
        output: builder('中断', '尚未提交'),
      },
      {
        role: 'builder',
        usage: currentUsage,
        writes: { 'feature.txt': '完成' },
        output: builder('恢复实现', '恢复实现'),
      },
      { role: 'reviewer', output: review() },
    ]);
    config(f, {
      quality: [
        {
          name: '等待释放',
          command: process.execPath,
          args: [
            '-e',
            "const fs = require('node:fs'); const timer = setInterval(() => { if (fs.existsSync('release')) clearInterval(timer); }, 20)",
          ],
        },
      ],
    });
    const first = f.run('build', '实现功能');
    assert.equal(first.code, 1);
    const { child, ended } = await startWaitingWorkflow(t, f, [
      'resume',
      String(first.data.runId),
    ]);
    const web = await startWeb(t, f);
    const summary = object(array((await web.get('/api/runs')).data.runs)[0]);
    const expected = [{ round: 0, role: 'builder', usage: currentUsage }];
    assert.equal(summary.status, 'running');
    assert.deepEqual(summary.usage, expected);
    const detail = (await web.get(`/api/runs/${String(first.data.runId)}`))
      .data;
    assert.deepEqual(detail.usage, expected);
    const records = array(detail.usageByAttempt).map(object);
    assert.deepEqual(
      records.map((row) => [row.attempt, row.usage]),
      [
        [1, firstUsage],
        [2, currentUsage],
      ],
    );
    const attempts = array(stages(detail, 'builder')[0]?.attempts).map(object);
    assert.deepEqual(
      records.map((row) => [row.attemptId, row.executionId]),
      attempts.map((row) => [row.id, row.executionId]),
    );
    assert.deepEqual(summary.usageByAttempt, detail.usageByAttempt);
    writeFileSync(join(f.checkout, 'release'), '继续');
    await ended;
    assert.equal(child.exitCode, 0);
    const completed = (await web.get(`/api/runs/${String(first.data.runId)}`))
      .data;
    assert.equal(completed.status, 'completed');
    assert.deepEqual(
      array(completed.usage).map((row) => object(row).usage),
      [currentUsage, null],
    );
  },
);

await test('web 日志按命令和字节范围读取，与 CLI 输出一致', async (t) => {
  const f = setup(t, []);
  writeFileSync(
    join(f.checkout, 'sofa.json'),
    JSON.stringify({
      version: 1,
      quality: [
        {
          name: '日志检查',
          command: process.execPath,
          args: [
            '-e',
            'process.stdout.write("abcdef");process.stderr.write("failure")',
          ],
        },
      ],
    }),
  );
  const run = f.run('quality');
  assert.equal(run.code, 0, run.stderr);
  const web = await startWeb(t, f);
  const path = `/api/runs/${String(run.data.runId)}`;
  const logs = await web.get(`${path}/logs`);
  assert.equal(logs.status, 200);
  const command = object(array(logs.data.commands)[0]);
  const query = `command=${String(command.id)}&offset=1&limit=3`;
  const chunk = await web.get(`${path}/logs?${query}`);
  assert.equal(chunk.status, 200);
  assert.equal(chunk.data.text, 'bcd');
  assert.equal(chunk.data.bytesRead, 3);
  assert.equal(chunk.data.nextOffset, 4);
  const stderr = await web.get(`${path}/logs?${query}&stream=stderr`);
  assert.equal(stderr.data.text, 'ail');
  const raw = spawnSync(
    process.execPath,
    [
      cli,
      'logs',
      String(run.data.runId),
      '--command',
      String(command.id),
      '--offset',
      '1',
      '--limit',
      '3',
    ],
    { cwd: f.checkout, env: f.env },
  );
  assert.equal(raw.status, 0);
  assert.equal(raw.stdout.toString(), chunk.data.text);
  assert.equal(
    (await web.get(`${path}/logs?command=${String(command.id)}&offset=999`))
      .data.bytesRead,
    0,
  );
});

await test('web 与 CLI 拒绝跨运行命令、未知尝试、越界日志引用及无效范围', async (t) => {
  const f = setup(t, []);
  const first = f.run('quality'),
    second = f.run('quality');
  const web = await startWeb(t, f);
  const path = `/api/runs/${String(first.data.runId)}`;
  const otherPath = `/api/runs/${String(second.data.runId)}`;
  const command = object(
    array((await web.get(`${path}/logs`)).data.commands)[0],
  );
  const other = object(
    array((await web.get(`${otherPath}/logs`)).data.commands)[0],
  );
  const detail = (await web.get(otherPath)).data;
  const attempt = object(array(object(array(detail.stages)[0]).attempts)[0]);
  for (const route of [
    `attempts/${String(attempt.id)}`,
    `events?attemptId=${String(attempt.id)}`,
  ]) {
    const response = await web.get(`${path}/${route}`);
    assert.equal(response.status, 404);
    assert.equal(object(response.data.error).code, 'attempt_not_found');
  }
  const wrong = await web.get(`${path}/logs?command=${String(other.id)}`);
  assert.equal(wrong.status, 404);
  assert.equal(object(wrong.data.error).code, 'command_not_found');
  assert.equal(
    f.run('logs', String(first.data.runId), '--command', String(other.id)).code,
    2,
  );
  for (const query of [
    'offset=-1',
    'offset=1.2',
    'offset=9007199254740992',
    'limit=0',
    'limit=1048577',
    'stream=stdin',
    'command=',
    'offset=0&offset=1',
    'unknown=x',
  ]) {
    assert.equal((await web.get(`${path}/logs?${query}`)).status, 400, query);
  }
  assert.equal((await web.get('/api/runs/missing/logs')).status, 404);
  assert.equal(
    (await web.get('/api/runs/missing/attempts/missing')).status,
    404,
  );
  assert.equal((await web.get(`${path}/attempts/%ZZ`)).status, 400);
  assert.equal((await web.get(`${path}/attempts/%2F`)).status, 400);
  const outside = join(f.root, 'outside.log');
  writeFileSync(outside, '不得读取');
  rmSync(String(command.stdout));
  symlinkSync(outside, String(command.stdout));
  const escaped = await web.get(`${path}/logs?command=${String(command.id)}`);
  assert.equal(escaped.status, 400);
  assert.equal(object(escaped.data.error).code, 'invalid_log');
  assert.doesNotMatch(JSON.stringify(escaped.data), /不得读取/);
  const cliResult = f.run(
    'logs',
    String(first.data.runId),
    '--command',
    String(command.id),
  );
  assert.equal(cliResult.code, 2);
  assert.match(cliResult.stderr, /日志引用超出运行目录/);
});

await test('web 拒绝 FIFO 日志且仍能响应其他查询', async (t) => {
  const f = setup(t, []);
  const run = f.run('quality');
  const web = await startWeb(t, f);
  const path = `/api/runs/${String(run.data.runId)}`;
  const command = object(
    array((await web.get(`${path}/logs`)).data.commands)[0],
  );
  rmSync(String(command.stdout));
  execFileSync('mkfifo', [String(command.stdout)]);
  try {
    const response = await web.get(
      `${path}/logs?command=${String(command.id)}`,
    );
    assert.equal(response.status, 400);
    assert.equal(object(response.data.error).code, 'invalid_log');
    assert.equal((await web.get('/api/runs')).status, 200);
  } finally {
    // 错误实现可能阻塞在 FIFO 打开，强制结束以确保回归失败也能收尾。
    web.child.kill('SIGKILL');
    await web.ended;
  }
});

await test('web 保留回复后进程退出且没有 turn 完成通知的诊断', async (t) => {
  const f = setup(t, [
    {
      role: 'planner',
      output: { summary: '已发布', issue },
      exitAfterReply: true,
    },
  ]);
  const run = f.run('plan', '中断诊断');
  assert.equal(run.data.status, 'interrupted');
  const web = await startWeb(t, f);
  const path = `/api/runs/${String(run.data.runId)}`;
  const detail = (await web.get(path)).data;
  const attempt = object(array(object(array(detail.stages)[0]).attempts)[0]);
  const response = await web.get(`${path}/attempts/${String(attempt.id)}`);
  const record = object(object(response.data.attempt).result);
  assert.match(String(record.error), /Codex 进程提前结束/);
  assert.equal(record.result, null);
  assert.deepEqual(JSON.parse(String(object(array(record.turns)[0]).reply)), {
    summary: '已发布',
    issue,
  });
});

await test('web 发布页面、静态资源与详情直达路由，缺库仍可加载且保持 API 合同', async (t) => {
  const f = setup(t, []);
  const web = await startWeb(t, f);
  const response = await fetch(web.url);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/html/);
  const html = await response.text();
  assert.match(html, /href="\/favicon\.png"/);
  const favicon = await fetch(`${web.url}/favicon.png`);
  assert.equal(favicon.status, 200);
  assert.match(favicon.headers.get('content-type') ?? '', /image\/png/);
  assert.ok((await favicon.arrayBuffer()).byteLength > 0);
  const resources = [
    ...html.matchAll(/(?:src|href)="(\/assets\/[^" ]+)"/g),
  ].map((match) => match[1]);
  assert.ok(resources.some((path) => path?.endsWith('.js')));
  assert.ok(resources.some((path) => path?.endsWith('.css')));
  for (const path of resources) {
    const asset = await fetch(web.url + path);
    assert.equal(asset.status, 200);
    const contentType = asset.headers.get('content-type') ?? '';
    if (path?.endsWith('.js')) assert.match(contentType, /javascript/);
    if (path?.endsWith('.css')) assert.match(contentType, /css/);
    assert.ok((await asset.text()).length > 0);
  }
  for (const path of ['/runs/example', '/runs/example/attempts/example']) {
    const page = await fetch(web.url + path);
    assert.equal(page.status, 200);
    assert.equal(await page.text(), html);
  }
  for (const path of [
    '/assets/missing.js',
    '/api/unknown',
    '/src/main.ts',
    '/package.json',
  ])
    assert.equal((await fetch(web.url + path)).status, 404);
  assert.equal((await fetch(web.url, { method: 'POST' })).status, 405);
  assert.equal((await web.get('/api/projects')).status, 503);
  assert.equal((await web.get('/api/runs')).status, 503);
  assert.deepEqual(readdirSync(f.home), []);
});

await test('恢复 run 后审查拒绝仍复用已保存的 builder 会话', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      threadId: 'saved-builder',
      output: builder('初次实现', '实现'),
    },
    { role: 'reviewer', fail: true },
    { role: 'reviewer', output: review(false) },
    {
      role: 'builder',
      threadId: 'saved-builder',
      output: builder('修复', '修复'),
    },
    { role: 'reviewer', output: review() },
  ]);
  const first = f.run('build', '实现功能');
  assert.equal(first.data.status, 'interrupted');
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  const calls = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .filter((entry) => entry.role === 'builder' && entry.method);
  assert.deepEqual(
    calls.map((entry) => [entry.method, entry.threadId]),
    [
      ['thread/start', undefined],
      ['thread/resume', 'saved-builder'],
    ],
  );
});
await test('builder 会话恢复失败记录技术中断，不静默新建会话', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('实现', '实现') },
    { role: 'reviewer', output: review(false) },
    { role: 'builder', threadError: 'session unavailable' },
  ]);
  const result = f.run('build', '实现功能');
  assert.equal(result.data.status, 'interrupted');
  assert.match(String(result.data.error), /session unavailable/);
  const calls = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .filter((entry) => entry.role === 'builder' && entry.method);
  assert.deepEqual(
    calls.map((entry) => entry.method),
    ['thread/start', 'thread/resume'],
  );
});

await test('quality passWhen 覆盖退出码、读取输出且 false 后继续整组检查', (t) => {
  const f = setup(t, []);
  config(f, {
    quality: [
      {
        name: '跳过',
        command: process.execPath,
        args: [
          '-e',
          'console.log(JSON.stringify({status:"skipped"})); process.exit(7)',
        ],
        passWhen:
          'JSON.parse(stdout).status !== "failed" && result.exitCode === 7',
      },
      {
        name: '拒绝',
        command: process.execPath,
        args: ['-e', 'console.error("failed")'],
        passWhen: '!stderr.includes("failed")',
      },
      {
        name: '后续',
        command: process.execPath,
        args: ['-e', 'process.exit(0)'],
      },
    ],
  });
  const run = f.run('quality');
  assert.equal(run.code, 1, run.stderr);
  assert.equal(run.data.status, 'completed');
  assert.equal(object(run.data.result).passed, false);
  assert.equal(array(object(run.data.result).checks).length, 3);
  config(f, {
    quality: [
      {
        name: '允许',
        command: process.execPath,
        args: ['-e', 'process.exit(7)'],
        passWhen: 'result.exitCode === 7',
      },
    ],
  });
  assert.equal(f.run('quality').code, 0);
});

await test('quality passWhen 拒绝无效配置及非布尔、抛错和超时表达式', (t) => {
  const f = setup(t, []);
  for (const passWhen of ['', 1, 'result.']) {
    config(f, {
      quality: [{ name: '语法', command: process.execPath, passWhen }],
    });
    const run = f.run('quality');
    assert.equal(run.code, 2);
    assert.match(run.stderr, /passWhen/);
  }
  for (const passWhen of [
    '1',
    'JSON.parse("invalid")',
    '(() => { while (true) {} })()',
    'Promise.resolve(true)',
  ]) {
    config(f, {
      quality: [
        { name: '求值', command: process.execPath, args: ['-e', ''], passWhen },
      ],
    });
    const run = f.run('quality');
    assert.equal(run.data.status, 'interrupted');
    assert.equal(object(run.data.result).passed, null);
  }
  config(f, {
    quality: [
      {
        name: '启动失败',
        command: 'sofa-nonexistent-check-command',
        passWhen: 'true',
      },
    ],
  });
  assert.equal(f.run('quality').data.status, 'interrupted');
});

async function retroReport(f: ReturnType<typeof setup>, runId: string) {
  const requested = f.run('retro', runId);
  assert.equal(requested.code, 0, requested.stderr);
  let shown = requested;
  for (let i = 0; i < 100; i++) {
    shown = f.run('show', runId, '--retro', '--json');
    assert.equal(shown.code, 0, shown.stderr);
    if (['reported', 'failed'].includes(String(shown.data.status))) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(shown.data.status, 'reported', JSON.stringify(shown.data));
  assert.deepEqual(f.run('show', runId, '--retro').data, shown.data);
  assert.deepEqual(f.run('show', runId, '--json').data.retro, shown.data);
  return object(shown.data.report);
}

await test('retro CLI 跨修复和恢复纳入成功创建的子会话并排除通信对象及其他运行', async (t) => {
  const ref = { threadId: 'U', turnId: 'later-turn', itemId: 'tool-error' };
  const report = {
    summary: '工具错误需要检查',
    report:
      '后续页的工具错误可由自动检查提前发现。T 的条目仅归属线程，不推断属于 A 或 B；已确认子会话 C 的正文不可读。',
    findings: [
      { severity: 'high', finding: '增加确定性检查', evidence: [ref] },
    ],
  };
  const f = setup(t, [
    { role: 'builder', threadId: 'T', output: builder('初次实现 A', '实现') },
    { role: 'reviewer', threadId: 'T', output: review(false) },
    { role: 'builder', threadId: 'T', fail: true },
    { role: 'builder', threadId: 'U', output: builder('恢复 D', '修复') },
    { role: 'reviewer', threadId: 'U', output: review() },
    {
      role: 'builder',
      threadId: 'unrelated',
      output: builder('另一运行', '实现'),
    },
    { role: 'reviewer', threadId: 'unrelated', output: review() },
    {
      role: 'retro',
      threadId: 'retro-self',
      output: report,
      evidenceChildren: {
        T: {
          'active:first': {
            error: { code: -32601, message: '旧版没有子会话枚举接口' },
          },
        },
      },
      evidencePages: {
        T: {
          first: {
            result: {
              data: [
                {
                  id: 'shared-turn',
                  items: [
                    {
                      id: 'shared-item',
                      type: 'agentMessage',
                      text: '共享上下文',
                    },
                    ...[
                      ['spawn-c', 'spawnAgent', 'completed', 'C'],
                      ['spawn-c-again', 'spawnAgent', 'completed', 'C'],
                      ['send', 'sendInput', 'completed', 'communication-only'],
                      ['wait', 'wait', 'completed', 'communication-only'],
                      ['failed-spawn', 'spawnAgent', 'failed', 'failed-child'],
                      [
                        'pending-spawn',
                        'spawnAgent',
                        'inProgress',
                        'pending-child',
                      ],
                      ['spawn-self', 'spawnAgent', 'completed', 'retro-self'],
                      ['spawn-other', 'spawnAgent', 'completed', 'unrelated'],
                    ].map(([id, tool, status, child]) => ({
                      id,
                      type: 'collabAgentToolCall',
                      tool,
                      status,
                      senderThreadId: 'T',
                      receiverThreadIds: [child],
                      agentsStates: {
                        [String(child)]: { status: 'completed' },
                      },
                    })),
                  ],
                },
              ],
              nextCursor: null,
            },
          },
        },
        C: {
          first: { error: { code: -32000, message: '子会话正文不可读取' } },
        },
        U: {
          first: {
            result: {
              data: [
                {
                  id: 'early-turn',
                  items: [
                    {
                      id: 'early-item',
                      type: 'agentMessage',
                      text: '开始恢复',
                    },
                  ],
                },
              ],
              nextCursor: 'page-2',
            },
          },
          'page-2': {
            result: {
              data: [
                {
                  id: 'later-turn',
                  items: [
                    {
                      id: 'tool-error',
                      type: 'commandExecution',
                      command: '检查导入',
                      cwd: '/checkout',
                      commandActions: [],
                      status: 'failed',
                      aggregatedOutput: '缺少导入',
                      exitCode: 1,
                    },
                  ],
                },
              ],
              nextCursor: null,
            },
          },
        },
      },
    },
  ]);
  const built = f.run('build', '实施');
  assert.equal(built.data.status, 'interrupted');
  const runId = String(built.data.runId);
  assert.equal(f.run('resume', runId).code, 0);
  const other = f.run('build', '另一任务');
  assert.equal(other.code, 0, other.stderr);
  const shown = f.run('show', runId);
  const attempts = array(shown.data.stages)
    .map(object)
    .flatMap((stage) =>
      array(stage.attempts).map((value) => ({
        stage: stage.key,
        round: stage.round,
        attempt: object(value),
      })),
    )
    .filter(({ attempt }) => attempt.result && object(attempt.result).role);
  const actual = await retroReport(f, runId);
  assert.deepEqual(actual.result, { role: 'retro', ...report });
  const evidence = object(actual.evidence);
  assert.equal(evidence.coverage, 'partial');
  assert.match(JSON.stringify(evidence.gaps), /C.*正文不可读/);
  assert.match(JSON.stringify(evidence.gaps), /能力限制.*thread\/list/);
  assert.deepEqual(
    array(evidence.threads).map((value) => object(value).threadId),
    ['T', 'U', 'C'],
  );
  for (const thread of array(evidence.threads).map(object)) {
    assert.deepEqual(
      thread.attempts,
      attempts
        .filter(
          ({ attempt }) => object(attempt.result).threadId === thread.threadId,
        )
        .map(({ stage, round, attempt }) => ({
          stage,
          round,
          attemptId: attempt.id,
        })),
    );
  }
  assert.deepEqual(object(array(evidence.threads)[2]).origins, [
    {
      kind: 'spawnAgent',
      parentThreadId: 'T',
      turnId: 'shared-turn',
      itemId: 'spawn-c',
    },
    {
      kind: 'spawnAgent',
      parentThreadId: 'T',
      turnId: 'shared-turn',
      itemId: 'spawn-c-again',
    },
  ]);
  assert.equal(array(object(array(evidence.threads)[0]).attempts).length, 3);
  assert.equal(array(object(array(evidence.threads)[1]).attempts).length, 2);
  assert.deepEqual(
    array(evidence.contents).map((value) => object(value).threadId),
    ['T', 'U', 'C'],
  );
  assert.ok(
    array(evidence.references).some(
      (value) => JSON.stringify(value) === JSON.stringify(ref),
    ),
  );
  const u = object(array(evidence.contents)[1]);
  assert.equal(array(u.turns).length, 2);
  assert.equal(JSON.stringify(u).includes('attemptId'), false);
  const trace = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line)));
  const reads = trace.filter((value) => value.method === 'thread/turns/list');
  assert.deepEqual(
    reads.map((value) => [
      value.threadId,
      value.cursor ?? null,
      value.itemsView,
    ]),
    [
      ['T', null, 'full'],
      ['U', null, 'full'],
      ['U', 'page-2', 'full'],
      ['C', null, 'full'],
    ],
  );
  const input = JSON.stringify(
    trace.find((value) => value.role === 'retro' && value.input),
  );
  assert.match(input, /tool-error/);
  assert.match(input, /子会话正文不可读取/);
  assert.equal(f.git('status', '--porcelain'), '');
});

await test('retro CLI 沿分页父子元数据递归调查并保留归属，重复及循环不重复读取', async (t) => {
  const child = { id: 'C', parentThreadId: 'T', cwd: '/delegated-checkout' };
  const archived = { id: 'archived-child', parentThreadId: 'T' };
  const grandchild = { id: 'G', parentThreadId: 'C' };
  const cycle = { id: 'T', parentThreadId: 'G' };
  const ref = { threadId: 'G', turnId: 'child-turn', itemId: 'child-message' };
  const collab = (
    id: string,
    tool: string,
    senderThreadId: string,
    receiver: string,
  ) => ({
    id,
    type: 'collabAgentToolCall',
    tool,
    status: 'completed',
    senderThreadId,
    receiverThreadIds: [receiver],
    agentsStates: { [receiver]: { status: 'completed' } },
  });
  const f = setup(t, [
    { role: 'builder', threadId: 'T', output: builder('完成', '实现') },
    { role: 'reviewer', threadId: 'T', output: review() },
    {
      role: 'builder',
      threadId: 'later-run',
      output: builder('后续运行', '实现'),
    },
    { role: 'reviewer', threadId: 'later-run', output: review() },
    {
      role: 'retro',
      threadId: 'retro-self',
      evidenceChildren: {
        T: {
          'active:first': {
            result: { data: [], nextCursor: 'children-page-2' },
          },
          'active:children-page-2': {
            result: {
              data: [
                child,
                child,
                { id: 'retro-self', parentThreadId: 'T' },
                { id: 'later-run', parentThreadId: 'T' },
                { id: 'communication-only', parentThreadId: 'someone-else' },
                { id: 'fork-only', parentThreadId: null, forkedFromId: 'T' },
              ],
              nextCursor: null,
            },
          },
          'archived:first': { result: { data: [archived], nextCursor: null } },
        },
        C: {
          'active:first': { result: { data: [grandchild], nextCursor: null } },
        },
        G: { 'active:first': { result: { data: [cycle], nextCursor: null } } },
      },
      evidencePages: {
        T: {
          first: {
            result: {
              data: [
                {
                  id: 'parent-turn',
                  items: [
                    collab('spawn-child', 'spawnAgent', 'T', 'C'),
                    collab('send', 'sendMessage', 'T', 'communication-only'),
                    collab('wait', 'wait', 'T', 'communication-only'),
                    collab(
                      'spoofed-sender',
                      'spawnAgent',
                      'someone-else',
                      'unowned',
                    ),
                    {
                      id: 'activity-only',
                      type: 'subAgentActivity',
                      kind: 'running',
                      agentThreadId: 'activity-only-child',
                      agentPath: '/root/child',
                    },
                  ],
                },
              ],
              nextCursor: null,
            },
          },
        },
        C: {
          first: {
            result: {
              data: [
                {
                  id: 'nested-turn',
                  items: [collab('spawn-grandchild', 'spawnAgent', 'C', 'G')],
                },
              ],
              nextCursor: null,
            },
          },
        },
        G: {
          first: {
            result: {
              data: [
                {
                  id: 'child-turn',
                  items: [
                    {
                      id: 'child-message',
                      type: 'agentMessage',
                      text: '后代发现缺少确定性检查',
                    },
                  ],
                },
              ],
              nextCursor: null,
            },
          },
        },
        'archived-child': {
          first: {
            result: {
              data: [
                {
                  id: 'archived-turn',
                  items: [
                    {
                      id: 'archived-message',
                      type: 'agentMessage',
                      text: '已归档委派工作',
                    },
                  ],
                },
              ],
              nextCursor: null,
            },
          },
        },
      },
      output: {
        summary: '调查后代',
        report: '后代 G 的工作表明应增加检查。',
        findings: [{ severity: 'high', finding: '增加检查', evidence: [ref] }],
      },
    },
  ]);
  const built = f.run('build', '原任务');
  assert.equal(built.code, 0, built.stderr);
  assert.equal(f.run('build', '后续任务').code, 0);
  const actual = await retroReport(f, String(built.data.runId));
  const evidence = object(actual.evidence);
  assert.equal(evidence.coverage, 'complete');
  assert.deepEqual(evidence.gaps, []);
  assert.deepEqual(
    array(evidence.threads).map((value) => object(value).threadId),
    ['T', 'C', 'archived-child', 'G'],
  );
  const threads = new Map(
    array(evidence.threads).map((value) => {
      const entry = object(value);
      return [entry.threadId, entry];
    }),
  );
  assert.deepEqual(threads.get('C')?.origins, [
    { kind: 'parentThreadId', parentThreadId: 'T', metadata: child },
    {
      kind: 'spawnAgent',
      parentThreadId: 'T',
      turnId: 'parent-turn',
      itemId: 'spawn-child',
    },
  ]);
  assert.deepEqual(threads.get('G')?.origins, [
    { kind: 'parentThreadId', parentThreadId: 'C', metadata: grandchild },
    {
      kind: 'spawnAgent',
      parentThreadId: 'C',
      turnId: 'nested-turn',
      itemId: 'spawn-grandchild',
    },
  ]);
  assert.deepEqual(threads.get('archived-child')?.origins, [
    { kind: 'parentThreadId', parentThreadId: 'T', metadata: archived },
  ]);
  assert.deepEqual(threads.get('T')?.origins, [
    { kind: 'parentThreadId', parentThreadId: 'G', metadata: cycle },
  ]);
  assert.deepEqual(threads.get('C')?.attempts, []);
  assert.deepEqual(object(array(object(actual.result).findings)[0]).evidence, [
    ref,
  ]);
  assert.ok(
    array(evidence.references).some(
      (value) => JSON.stringify(value) === JSON.stringify(ref),
    ),
  );
  const trace = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line)));
  assert.deepEqual(
    trace
      .filter((value) => value.method === 'thread/turns/list')
      .map((value) => value.threadId),
    ['T', 'C', 'archived-child', 'G'],
  );
  assert.deepEqual(
    array(evidence.contents).map((value) => object(value).threadId),
    ['T', 'C', 'archived-child', 'G'],
  );
  assert.equal(f.git('status', '--porcelain'), '');
});

await test('retro CLI 子会话元数据损坏和分页中断保留同页归属及可读正文', async (t) => {
  const child = { id: 'C', parentThreadId: 'T' };
  const f = setup(t, [
    { role: 'builder', threadId: 'T', output: builder('完成', '实现') },
    { role: 'reviewer', threadId: 'T', output: review() },
    {
      role: 'retro',
      threadId: 'retro-self',
      evidenceChildren: {
        T: {
          'active:first': {
            result: {
              data: [{ parentThreadId: 'T' }, child],
              nextCursor: 'broken-children-page',
            },
          },
          'active:broken-children-page': {
            error: { code: -32000, message: '子会话索引读取中断' },
          },
        },
      },
      output: {
        summary: '部分调查',
        report: '子会话元数据存在缺口，仅据可读正文调查。',
        findings: [],
      },
    },
  ]);
  const built = f.run('build', '实施');
  assert.equal(built.code, 0, built.stderr);
  const actual = await retroReport(f, String(built.data.runId));
  const evidence = object(actual.evidence);
  assert.deepEqual(
    array(evidence.threads).map((value) => object(value).threadId),
    ['T', 'C'],
  );
  assert.deepEqual(object(array(evidence.threads)[1]).origins, [
    { kind: 'parentThreadId', parentThreadId: 'T', metadata: child },
  ]);
  assert.equal(evidence.coverage, 'partial');
  assert.match(JSON.stringify(evidence.gaps), /T.*thread.id/);
  assert.match(
    JSON.stringify(evidence.gaps),
    /T.*broken-children-page.*子会话索引读取中断/,
  );
  assert.deepEqual(
    array(evidence.references).map((value) => object(value).threadId),
    ['T', 'C'],
  );
});

await test('retro CLI 分页中断保留已读正文并说明中断游标', async (t) => {
  const f = setup(t, [
    { role: 'builder', threadId: 'source', output: builder('完成', '实现') },
    { role: 'reviewer', threadId: 'source', output: review() },
    {
      role: 'retro',
      evidencePages: {
        source: {
          first: {
            result: {
              data: [
                {
                  id: 'first-turn',
                  items: [
                    {
                      id: 'first-item',
                      type: 'agentMessage',
                      text: '可读部分',
                    },
                  ],
                },
              ],
              nextCursor: 'broken-page',
            },
          },
          'broken-page': { error: { code: -32000, message: '存储读取中断' } },
        },
      },
      output: {
        summary: '部分可读',
        report: '后续分页中断，仅调查首批正文。',
        findings: [],
      },
    },
  ]);
  const built = f.run('build', '实施');
  assert.equal(built.code, 0, built.stderr);
  const report = await retroReport(f, String(built.data.runId));
  const evidence = object(report.evidence);
  assert.equal(evidence.coverage, 'partial');
  assert.match(
    JSON.stringify(evidence.gaps),
    /分页中断.*broken-page.*存储读取中断/,
  );
  assert.deepEqual(evidence.references, [
    { threadId: 'source', turnId: 'first-turn', itemId: 'first-item' },
  ]);
  assert.equal(array(object(array(evidence.contents)[0]).turns).length, 1);
});

await test('retro CLI 旧版缺少读取接口时报告能力限制并列出实际原始记录', async (t) => {
  const f = setup(t, [
    { role: 'builder', threadId: 'source', output: builder('完成', '实现') },
    { role: 'reviewer', threadId: 'source', output: review() },
    {
      role: 'retro',
      threadId: 'retro-self',
      evidencePages: {
        source: {
          first: { error: { code: -32601, message: 'Method not found' } },
        },
      },
      output: {
        summary: '取证受限',
        report:
          '当前 Codex 不支持会话读取，仅有 SOFA 原始记录可核对，无法调查会话正文。',
        findings: [],
      },
    },
  ]);
  const built = f.run('build', '实施');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const original = f.run('show', runId);
  const report = await retroReport(f, runId);
  const evidence = object(report.evidence);
  assert.equal(evidence.coverage, 'unreadable');
  assert.match(
    JSON.stringify(evidence.gaps),
    /能力限制.*thread\/turns\/list.*Method not found/,
  );
  assert.deepEqual(evidence.references, []);
  assert.deepEqual(evidence.contents, [{ threadId: 'source', turns: [] }]);
  assert.deepEqual(object(report.result).findings, []);
  const materials = array(evidence.materials).map(object);
  const attempts = array(original.data.stages)
    .map(object)
    .flatMap((stage) => array(stage.attempts).map(object));
  assert.deepEqual(
    materials
      .filter((entry) => entry.kind === 'attempt')
      .map((entry) => entry.attemptId),
    attempts.filter((entry) => entry.result !== null).map((entry) => entry.id),
  );
  for (const entry of materials.filter((entry) => entry.kind !== 'attempt')) {
    assert.equal(
      readFileSync(String(entry.path), 'utf8').includes('retro-self'),
      false,
    );
    const log = spawnSync(
      process.execPath,
      [
        cli,
        'logs',
        runId,
        '--command',
        String(entry.commandId),
        '--stream',
        String(entry.kind),
      ],
      { cwd: f.checkout, env: f.env, encoding: 'utf8' },
    );
    assert.equal(log.status, 0, log.stderr);
  }
  const input = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line)))
    .find((value) => value.role === 'retro' && value.input);
  assert.match(JSON.stringify(input), /能力限制/);
  assert.match(JSON.stringify(input), /materials/);
});

await test('retro CLI 正文全不可读仍有可查询的取证缺口报告', async (t) => {
  const f = setup(t, [
    { role: 'builder', threadId: 'empty', output: builder('完成', '实现') },
    { role: 'reviewer', threadId: 'denied', output: review() },
    {
      role: 'retro',
      threadId: 'retro-self',
      evidencePages: {
        empty: {
          first: {
            result: {
              data: [
                { id: 'empty-turn', items: [] },
                {
                  id: 'blank-turn',
                  items: [
                    { id: 'blank-message', type: 'agentMessage', text: '' },
                    { id: 'blank-user', type: 'userMessage', content: [] },
                  ],
                },
              ],
              nextCursor: null,
            },
          },
        },
        denied: {
          first: { error: { code: -32000, message: '正文无访问权限' } },
        },
      },
      output: {
        summary: '会话正文无法调查',
        report: '会话正文全部不可读，已保留原始记录与具体缺口；没有环境建议。',
        findings: [],
      },
    },
  ]);
  const built = f.run('build', '实施');
  assert.equal(built.code, 0, built.stderr);
  const report = await retroReport(f, String(built.data.runId));
  const evidence = object(report.evidence);
  assert.equal(evidence.coverage, 'unreadable');
  assert.deepEqual(evidence.references, []);
  assert.match(JSON.stringify(evidence.gaps), /empty：正文不可读/);
  assert.match(
    JSON.stringify(evidence.gaps),
    /denied：正文不可读.*正文无访问权限/,
  );
  assert.equal(array(evidence.contents).length, 2);
  assert.match(String(object(report.result).report), /全部不可读/);
  assert.deepEqual(object(report.result).findings, []);
});

await test('retro CLI 缺失工具输出保留原始材料但不计为可读引用', async (t) => {
  const turns = [
    {
      id: 'source-turn',
      items: [
        { id: 'missing-output', type: 'functionCallOutput', name: 'tool' },
      ],
    },
  ];
  const f = setup(t, [
    { role: 'builder', threadId: 'source', output: builder('完成', '实现') },
    { role: 'reviewer', threadId: 'source', output: review() },
    {
      role: 'retro',
      threadId: 'retro-self',
      evidencePages: {
        source: { first: { result: { data: turns, nextCursor: null } } },
      },
      output: {
        summary: '工具输出缺失',
        report: '原始工具条目可查，output 字段缺失，无法调查输出正文。',
        findings: [],
      },
    },
  ]);
  const built = f.run('build', '实施');
  assert.equal(built.code, 0, built.stderr);
  const report = await retroReport(f, String(built.data.runId));
  const evidence = object(report.evidence);
  assert.equal(evidence.coverage, 'unreadable');
  assert.deepEqual(object(array(evidence.contents)[0]).turns, turns);
  assert.deepEqual(evidence.references, []);
  assert.match(
    JSON.stringify(evidence.gaps),
    /missing-output.*字段缺失.*output/,
  );
  assert.match(JSON.stringify(evidence.gaps), /missing-output.*正文不可读/);
});

await test('retro CLI 用户消息按嵌套内容判断正文，空文本和元数据不能充当引用', async (t) => {
  for (const [name, message, visible, coverage, fieldGap] of [
    [
      '空文本',
      { content: [{ type: 'text', text: '' }] },
      false,
      'unreadable',
      false,
    ],
    [
      '空白文本及可读消息',
      { content: [{ type: 'text', text: '  ' }] },
      true,
      'partial',
      false,
    ],
    [
      '嵌套字段错误',
      { content: [{ type: 'text', text: 7 }] },
      false,
      'unreadable',
      true,
    ],
    [
      '缺 content 但有额外 text',
      { text: '不能替代 content 的额外字段' },
      false,
      'unreadable',
      true,
    ],
    [
      '可读文本及媒体位置',
      {
        content: [
          { type: 'text', text: '实际输入' },
          { type: 'image', url: 'https://example.invalid/image.png' },
        ],
      },
      false,
      'complete',
      false,
    ],
  ] as const) {
    await t.test(name, async (t) => {
      const turns = [
        {
          id: 'source-turn',
          items: [
            { id: 'user-input', type: 'userMessage', ...message },
            ...(visible
              ? [
                  {
                    id: 'visible-message',
                    type: 'agentMessage',
                    text: '实际可读正文',
                  },
                ]
              : []),
          ],
        },
      ];
      const f = setup(t, [
        {
          role: 'builder',
          threadId: 'source',
          output: builder('完成', '实现'),
        },
        { role: 'reviewer', threadId: 'source', output: review() },
        {
          role: 'retro',
          threadId: 'retro-self',
          evidencePages: {
            source: { first: { result: { data: turns, nextCursor: null } } },
          },
          output: {
            summary: '调查完成',
            report: '只使用实际可读内容；空正文及字段错误均按读取结果记录。',
            findings: [],
          },
        },
      ]);
      const built = f.run('build', '实施');
      assert.equal(built.code, 0, built.stderr);
      const report = await retroReport(f, String(built.data.runId));
      const evidence = object(report.evidence);
      assert.equal(evidence.coverage, coverage);
      assert.deepEqual(object(array(evidence.contents)[0]).turns, turns);
      assert.deepEqual(
        evidence.references,
        (coverage === 'complete'
          ? ['user-input']
          : visible
            ? ['visible-message']
            : []
        ).map((itemId) => ({
          threadId: 'source',
          turnId: 'source-turn',
          itemId,
        })),
      );
      if (coverage === 'complete') assert.deepEqual(evidence.gaps, []);
      else
        assert.match(JSON.stringify(evidence.gaps), /user-input.*正文不可读/);
      assert.equal(
        /字段缺失|字段无效/.test(JSON.stringify(evidence.gaps)),
        fieldGap,
      );
    });
  }
});

await test('retro CLI 已知类型缺必需字段或正文为空时不能由额外元数据充当引用', async (t) => {
  const invalid = [
    {
      id: 'agent',
      type: 'agentMessage',
      content: [{ type: 'text', text: '额外字段' }],
    },
    { id: 'plan', type: 'plan', text: '' },
    { id: 'hook', type: 'hookPrompt', fragments: [] },
    {
      id: 'empty-output',
      type: 'functionCallOutput',
      name: 'tool',
      output: '',
    },
    {
      id: 'empty-output-part',
      type: 'functionCallOutput',
      name: 'tool',
      output: [{ type: 'input_text', text: '' }],
    },
    { id: 'command', type: 'commandExecution' },
    { id: 'files', type: 'fileChange' },
    { id: 'mcp', type: 'mcpToolCall', server: 'server', tool: 'tool' },
    { id: 'dynamic', type: 'dynamicToolCall', tool: 'tool' },
    { id: 'collab', type: 'collabAgentToolCall', tool: 'spawnAgent' },
    { id: 'subagent', type: 'subAgentActivity', kind: 'running' },
    { id: 'web', type: 'webSearch' },
    { id: 'view', type: 'imageView' },
    { id: 'sleep', type: 'sleep' },
    { id: 'generation', type: 'imageGeneration' },
    { id: 'enter-review', type: 'enteredReviewMode' },
    { id: 'exit-review', type: 'exitedReviewMode' },
    { id: 'unknown', type: 'futureItem', text: '未知类型中的材料' },
    { id: 'prototype', type: 'toString' },
  ].map((item) => ({ ...item, status: 'completed', unrelated: '附加元数据' }));
  const turns = [
    {
      id: 'source-turn',
      items: [
        ...invalid,
        { id: 'visible-message', type: 'agentMessage', text: '实际可读正文' },
      ],
    },
  ];
  const f = setup(t, [
    { role: 'builder', threadId: 'source', output: builder('完成', '实现') },
    { role: 'reviewer', threadId: 'source', output: review() },
    {
      role: 'retro',
      threadId: 'retro-self',
      evidencePages: {
        source: { first: { result: { data: turns, nextCursor: null } } },
      },
      output: {
        summary: '部分可读',
        report: '仅依据实际可读消息调查，缺失字段及空正文保留取证缺口。',
        findings: [],
      },
    },
  ]);
  const built = f.run('build', '实施');
  assert.equal(built.code, 0, built.stderr);
  const report = await retroReport(f, String(built.data.runId));
  const evidence = object(report.evidence);
  assert.equal(evidence.coverage, 'partial');
  assert.deepEqual(object(array(evidence.contents)[0]).turns, turns);
  assert.deepEqual(evidence.references, [
    { threadId: 'source', turnId: 'source-turn', itemId: 'visible-message' },
  ]);
  const gaps = array(evidence.gaps).map(String);
  for (const item of invalid)
    assert.ok(
      gaps.some((gap) => gap.startsWith(`source/source-turn/${item.id}：`)),
      item.id,
    );
  assert.match(JSON.stringify(gaps), /能力限制.*futureItem/);
});

await test('retro CLI 合法工具操作与结构化正文在字段校验后仍可引用', async (t) => {
  const items = [
    {
      id: 'output-text',
      type: 'functionCallOutput',
      name: 'tool',
      output: '0',
    },
    {
      id: 'output-parts',
      type: 'functionCallOutput',
      name: 'tool',
      output: [
        { type: 'input_text', text: '工具返回的正文' },
        { type: 'input_image', file_id: 'file-1' },
      ],
    },
    { id: 'plan', type: 'plan', text: '执行计划' },
    {
      id: 'hook',
      type: 'hookPrompt',
      fragments: [{ text: '钩子指令', hookRunId: 'hook-run' }],
    },
    {
      id: 'command',
      type: 'commandExecution',
      command: 'true',
      cwd: '/checkout',
      status: 'completed',
      commandActions: [],
      aggregatedOutput: '',
      exitCode: 0,
    },
    {
      id: 'file',
      type: 'fileChange',
      changes: [{ path: 'file.txt', kind: { type: 'add' }, diff: '+内容' }],
      status: 'completed',
    },
    {
      id: 'mcp',
      type: 'mcpToolCall',
      server: 'server',
      tool: 'tool',
      status: 'completed',
      arguments: null,
      result: { content: [{ type: 'text', text: 'MCP 返回' }] },
    },
    {
      id: 'dynamic',
      type: 'dynamicToolCall',
      tool: 'tool',
      status: 'completed',
      arguments: {},
      contentItems: [{ type: 'inputText', text: '动态工具返回' }],
    },
    {
      id: 'collab',
      type: 'collabAgentToolCall',
      tool: 'sendInput',
      status: 'completed',
      senderThreadId: 'source',
      receiverThreadIds: ['child'],
      agentsStates: { child: { status: 'completed', message: '任务完成' } },
    },
    {
      id: 'subagent',
      type: 'subAgentActivity',
      kind: 'running',
      agentThreadId: 'child',
      agentPath: '/root/child',
    },
    { id: 'web-query', type: 'webSearch', query: '查询' },
    {
      id: 'web-action',
      type: 'webSearch',
      query: '',
      action: { type: 'search', query: 'search' },
    },
    {
      id: 'web-results',
      type: 'webSearch',
      query: '',
      results: [{ title: '实际结果' }],
    },
    { id: 'view', type: 'imageView', path: '/checkout/image.png' },
    { id: 'sleep', type: 'sleep', durationMs: 0 },
    {
      id: 'generation',
      type: 'imageGeneration',
      status: 'completed',
      result: 'image-result',
    },
    { id: 'enter', type: 'enteredReviewMode', review: '审查要求' },
    { id: 'exit', type: 'exitedReviewMode', review: '审查结果' },
    { id: 'compact', type: 'contextCompaction' },
  ];
  const turns = [{ id: 'source-turn', items }];
  const f = setup(t, [
    { role: 'builder', threadId: 'source', output: builder('完成', '实现') },
    { role: 'reviewer', threadId: 'source', output: review() },
    {
      role: 'retro',
      threadId: 'retro-self',
      evidencePages: {
        source: { first: { result: { data: turns, nextCursor: null } } },
      },
      output: {
        summary: '完成调查',
        report: '完整读取可调查正文及合法事件，无改进建议。',
        findings: [],
      },
    },
  ]);
  const built = f.run('build', '实施');
  assert.equal(built.code, 0, built.stderr);
  const report = await retroReport(f, String(built.data.runId));
  const evidence = object(report.evidence);
  assert.equal(evidence.coverage, 'complete');
  assert.deepEqual(evidence.gaps, []);
  assert.deepEqual(object(array(evidence.contents)[0]).turns, turns);
  assert.deepEqual(
    evidence.references,
    items.map((item) => ({
      threadId: 'source',
      turnId: 'source-turn',
      itemId: item.id,
    })),
  );
});

await test('retro CLI 空 reasoning 不充当可读正文或引用，并区分合法空值与字段错误', async (t) => {
  for (const [name, reasoning, visible, coverage, invalid] of [
    ['空数组', { summary: [], content: [] }, false, 'unreadable', false],
    ['默认空数组', {}, false, 'unreadable', false],
    ['空白正文', { summary: [' '], content: [''] }, true, 'partial', false],
    ['字段错误', { summary: null, content: [1] }, true, 'partial', true],
  ] as const) {
    await t.test(name, async (t) => {
      const items = [
        { id: 'empty-reasoning', type: 'reasoning', ...reasoning },
        ...(visible
          ? [
              {
                id: 'visible-message',
                type: 'agentMessage',
                text: '实际可读正文',
              },
            ]
          : []),
      ];
      const turns = [{ id: 'source-turn', items }];
      const f = setup(t, [
        {
          role: 'builder',
          threadId: 'source',
          output: builder('完成', '实现'),
        },
        { role: 'reviewer', threadId: 'source', output: review() },
        {
          role: 'retro',
          threadId: 'retro-self',
          evidencePages: {
            source: { first: { result: { data: turns, nextCursor: null } } },
          },
          output: {
            summary: '有取证缺口',
            report: 'reasoning 正文不可读，仅根据实际可见内容调查。',
            findings: [],
          },
        },
      ]);
      const built = f.run('build', '实施');
      assert.equal(built.code, 0, built.stderr);
      const report = await retroReport(f, String(built.data.runId));
      const evidence = object(report.evidence);
      assert.equal(evidence.coverage, coverage);
      assert.deepEqual(object(array(evidence.contents)[0]).turns, turns);
      assert.deepEqual(
        evidence.references,
        visible
          ? [
              {
                threadId: 'source',
                turnId: 'source-turn',
                itemId: 'visible-message',
              },
            ]
          : [],
      );
      const gaps = array(evidence.gaps).map(String);
      assert.ok(
        gaps.some(
          (gap) =>
            gap.includes('empty-reasoning') && gap.includes('正文不可读'),
        ),
      );
      assert.equal(
        gaps.some(
          (gap) => gap.includes('字段缺失') || gap.includes('字段无效'),
        ),
        invalid,
      );
      const input = readFileSync(f.trace, 'utf8')
        .trim()
        .split('\n')
        .map((line) => object(JSON.parse(line)))
        .find((entry) => entry.role === 'retro' && entry.input);
      for (const gap of gaps) assert.ok(JSON.stringify(input).includes(gap));
    });
  }
});

await test('retro CLI 合法 contextCompaction 标记不制造正文缺口并保留可读 reasoning 引用', async (t) => {
  for (const [name, items, coverage, refs] of [
    [
      '仅事件标记',
      [{ id: 'compaction', type: 'contextCompaction' }],
      'complete',
      ['compaction'],
    ],
    [
      '正文及事件标记',
      [
        { id: 'visible-message', type: 'agentMessage', text: '实际可读正文' },
        {
          id: 'reasoning-summary',
          type: 'reasoning',
          summary: ['可读摘要'],
          content: [],
        },
        {
          id: 'reasoning-content',
          type: 'reasoning',
          summary: [],
          content: ['可读推理'],
        },
        { id: 'compaction', type: 'contextCompaction' },
      ],
      'complete',
      [
        'visible-message',
        'reasoning-summary',
        'reasoning-content',
        'compaction',
      ],
    ],
    ['事件标记缺 ID', [{ type: 'contextCompaction' }], 'partial', []],
  ] as const) {
    await t.test(name, async (t) => {
      const turns = [{ id: 'source-turn', items }];
      const f = setup(t, [
        {
          role: 'builder',
          threadId: 'source',
          output: builder('完成', '实现'),
        },
        { role: 'reviewer', threadId: 'source', output: review() },
        {
          role: 'retro',
          threadId: 'retro-self',
          evidencePages: {
            source: { first: { result: { data: turns, nextCursor: null } } },
          },
          output: {
            summary: '完成调查',
            report: '保留读取到的事件及正文，无环境改进建议。',
            findings: [],
          },
        },
      ]);
      const built = f.run('build', '实施');
      assert.equal(built.code, 0, built.stderr);
      const report = await retroReport(f, String(built.data.runId));
      const evidence = object(report.evidence);
      assert.equal(evidence.coverage, coverage);
      assert.deepEqual(object(array(evidence.contents)[0]).turns, turns);
      assert.deepEqual(
        evidence.references,
        refs.map((itemId) => ({
          threadId: 'source',
          turnId: 'source-turn',
          itemId,
        })),
      );
      if (coverage === 'complete') assert.deepEqual(evidence.gaps, []);
      else
        assert.deepEqual(evidence.gaps, [
          'source/source-turn/item[0]：字段缺失 item.id',
        ]);
    });
  }
});

await test('retro CLI 缺线程 ID 的历史尝试保留缺口和恢复后的可读正文', async (t) => {
  const f = setup(t, [
    { role: 'builder', threadError: '尚未创建会话' },
    { role: 'builder', threadId: 'restored', output: builder('恢复', '实现') },
    { role: 'reviewer', threadId: 'restored', output: review() },
    {
      role: 'retro',
      threadId: 'retro-self',
      output: {
        summary: '部分可读',
        report: '早期尝试缺少线程 ID，只调查恢复后的正文。',
        findings: [],
      },
    },
  ]);
  const interrupted = f.run('build', '实施');
  assert.equal(interrupted.data.status, 'interrupted');
  const runId = String(interrupted.data.runId);
  assert.equal(f.run('resume', runId).code, 0);
  const stages = array(f.run('show', runId).data.stages).map(object);
  const stage = stages.find((value) => value.key === 'builder');
  assert.ok(stage);
  const missing = object(array(stage.attempts)[0]);
  const report = await retroReport(f, runId);
  const evidence = object(report.evidence);
  assert.equal(evidence.coverage, 'partial');
  assert.ok(
    array(evidence.gaps).some((gap) =>
      String(gap).includes(`${String(missing.id)}：未记录线程 ID`),
    ),
  );
  assert.deepEqual(
    array(evidence.threads).map((value) => object(value).threadId),
    ['restored'],
  );
  assert.ok(
    array(evidence.materials)
      .map(object)
      .some(
        (value) => value.kind === 'attempt' && value.attemptId === missing.id,
      ),
  );
  assert.equal(array(evidence.references).length, 1);
});

await test('retro CLI 发现必须引用实际可读条目，格式纠正不能引用自身或其他运行', async (t) => {
  const report = {
    summary: '可核实的建议',
    report: '可见工具错误应接入检查。',
    findings: [
      {
        severity: 'high',
        finding: '接入检查',
        evidence: [
          { threadId: 'source', turnId: 'source-turn', itemId: 'source-item' },
        ],
      },
    ],
  };
  const f = setup(t, [
    { role: 'builder', threadId: 'source', output: builder('完成', '实现') },
    { role: 'reviewer', threadId: 'source', output: review() },
    {
      role: 'retro',
      threadId: 'retro-self',
      replies: [
        {
          ...report,
          findings: [
            {
              severity: 'high',
              finding: '未知会话中的建议',
              evidence: [
                {
                  threadId: 'other-run',
                  turnId: 'hidden-turn',
                  itemId: 'hidden-item',
                },
              ],
            },
          ],
        },
        {
          ...report,
          findings: [
            {
              severity: 'high',
              finding: '自我引用',
              evidence: [
                { threadId: 'retro-self', turnId: '1', itemId: 'message' },
              ],
            },
          ],
        },
        report,
      ],
    },
  ]);
  const built = f.run('build', '实施');
  assert.equal(built.code, 0, built.stderr);
  const actual = await retroReport(f, String(built.data.runId));
  assert.deepEqual(actual.result, { role: 'retro', ...report });
});

await test('retro CLI 在调查前标明字段缺失并保留部分正文与实际材料', async (t) => {
  const turns = [
    { items: [{ id: 'orphan', type: 'agentMessage', text: '轮次无 ID' }] },
    {
      id: 'visible-turn',
      items: [
        { type: 'agentMessage', text: '条目无 ID' },
        { id: 'no-type', text: '类型缺失' },
        { id: 'no-body', type: 'agentMessage' },
        { id: 'visible-item', type: 'agentMessage', text: '可见材料' },
      ],
    },
  ];
  const f = setup(t, [
    { role: 'builder', threadId: 'source', output: builder('完成', '实现') },
    { role: 'reviewer', threadId: 'source', output: review() },
    {
      role: 'retro',
      threadId: 'retro-self',
      evidencePages: {
        source: { first: { result: { data: turns, nextCursor: null } } },
      },
      output: {
        summary: '部分可读',
        report: '仅依据可见材料，字段不全限制调查。',
        findings: [],
      },
    },
  ]);
  const built = f.run('build', '实施');
  assert.equal(built.code, 0, built.stderr);
  const report = await retroReport(f, String(built.data.runId));
  const evidence = object(report.evidence);
  assert.equal(evidence.coverage, 'partial');
  assert.deepEqual(object(array(evidence.contents)[0]).turns, turns);
  for (const field of ['id', 'type', '正文'])
    assert.match(JSON.stringify(evidence.gaps), new RegExp(field));
  const input = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line)))
    .find((entry) => entry.role === 'retro' && entry.input);
  assert.ok(input);
  for (const gap of array(evidence.gaps))
    assert.ok(JSON.stringify(input.input).includes(String(gap)));
  const materials = array(evidence.materials).map(object);
  assert.ok(
    materials.some((entry) => entry.kind === 'attempt' && entry.attemptId),
  );
  const logs = materials.filter((entry) => entry.kind === 'stdout');
  assert.ok(logs.length > 0);
  for (const log of logs) assert.ok(existsSync(String(log.path)));
});

await test('retro CLI 按原运行独立调查单线程并通过 show 返回实际报告与引用', async (t) => {
  const report = {
    summary: '检查接线可改进',
    report: '实际复盘正文：把机械性导入错误交给现有检查。',
    findings: [
      {
        severity: 'high',
        finding: '检查没有接线',
        evidence: [
          { threadId: 'source', turnId: 'source-turn', itemId: 'source-item' },
        ],
      },
    ],
  };
  const f = setup(t, [
    {
      role: 'builder',
      threadId: 'source',
      output: builder('完成', '实现功能'),
    },
    { role: 'reviewer', threadId: 'source', output: review() },
    { role: 'retro', threadId: 'retro-thread', output: report },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const requested = f.run('retro', runId);
  assert.equal(requested.code, 0, requested.stderr);
  let result = requested;
  for (let i = 0; i < 100; i++) {
    result = f.run('show', runId, '--retro', '--json');
    assert.equal(result.code, 0, result.stderr);
    if (result.data.status === 'reported' || result.data.status === 'failed')
      break;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(result.data.status, 'reported', JSON.stringify(result.data));
  assert.deepEqual(object(result.data.report).result, {
    role: 'retro',
    ...report,
  });
  assert.deepEqual(object(object(result.data.report).evidence).references, [
    { threadId: 'source', turnId: 'source-turn', itemId: 'source-item' },
  ]);
  assert.deepEqual(object(object(result.data.report).evidence).gaps, []);
  assert.equal(object(f.run('show', runId).data.retro).status, 'reported');
  const trace = readFileSync(f.trace, 'utf8');
  assert.match(trace, /source-item/);
  assert.match(trace, new RegExp(runId));
  assert.match(trace, /sofa-readonly/);
  const retro = object(
    trace
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown)
      .find(
        (value) =>
          object(value).role === 'retro' && 'instructions' in object(value),
      ),
  );
  for (const file of ['retro.md', 'writing-for-agents.md'])
    assert.ok(
      String(retro.instructions).includes(
        readFileSync(resolve('src/modules/agents/prompts', file), 'utf8'),
      ),
    );
  assert.equal(retro.approvalPolicy, 'never');
  assert.equal(f.git('status', '--porcelain'), '');
});

await test('retro CLI 保留配置快照，零建议也是报告，并复用并发认领且释放工作区', async (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      threadId: 'source',
      output: builder('完成', '实现功能'),
    },
    { role: 'reviewer', threadId: 'source', output: review() },
    {
      role: 'retro',
      output: {
        summary: '无需建议',
        report: '已调查完整正文，未发现需要改进之处。',
        findings: [],
      },
      waitForFile: 'release-retro',
    },
  ]);
  const configPath = join(f.checkout, 'sofa.json');
  const config = object(JSON.parse(readFileSync(configPath, 'utf8')));
  config.roles = {
    retro: { promptFile: 'retro-prompt.md', model: 'snapshot-model' },
  };
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(join(f.checkout, 'retro-prompt.md'), '原运行的复盘指令');
  f.git('add', '.');
  f.git('commit', '-qm', '配置复盘');
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  writeFileSync(join(f.checkout, 'retro-prompt.md'), '请求时的新指令');
  const requests = await Promise.all(
    [0, 1, 2].map(async () => {
      const child = spawn(process.execPath, [cli, 'retro', runId], {
        cwd: f.checkout,
        env: f.env,
      });
      let stderr = '';
      child.stderr.on('data', (data: Buffer) => {
        stderr += data.toString();
      });
      child.stdout.resume();
      const closed: unknown[] = await once(child, 'close');
      assert.equal(closed[0], 0, stderr);
    }),
  );
  assert.equal(requests.length, 3);
  for (let i = 0; i < 100; i++) {
    if (readFileSync(f.trace, 'utf8').includes('原运行的复盘指令')) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const pending = f.run('show', runId, '--retro', '--json');
  assert.equal(pending.data.status, 'running');
  const trace = readFileSync(f.trace, 'utf8');
  assert.equal(
    trace
      .split('\n')
      .filter(
        (line) =>
          line.includes('"role":"retro"') && line.includes('"instructions"'),
      ).length,
    1,
  );
  assert.match(trace, /原运行的复盘指令/);
  assert.doesNotMatch(trace, /请求时的新指令/);
  const root = join(f.home, '.sofa', 'runs', runId, 'retro');
  assert.equal(existsSync(join(root, 'protected-before.json')), false);
  // 请求进程已退出；复盘暂停时仍能取得工作区锁并完成另一运行。
  assert.equal(f.run('quality').code, 0);
  writeFileSync(join(f.checkout, 'README.md'), '下一次运行的新改动');
  writeFileSync(join(f.checkout, 'release-retro'), '继续');
  let shown = pending;
  for (let i = 0; i < 100; i++) {
    shown = f.run('show', runId, '--retro');
    if (shown.data.status === 'reported') break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(shown.data.status, 'reported', JSON.stringify(shown.data));
  assert.deepEqual(object(object(shown.data.report).result).findings, []);
  assert.equal(
    readFileSync(join(f.checkout, 'README.md'), 'utf8'),
    '下一次运行的新改动',
  );
  assert.deepEqual(f.run('retro', runId).data, shown.data);
});

await test('retro CLI 在工作流开始前拒绝无效配置且不生成运行', (t) => {
  const f = setup(t, []);
  const configPath = join(f.checkout, 'sofa.json');
  const config = object(JSON.parse(readFileSync(configPath, 'utf8')));
  config.roles = { retro: { promptFile: 'missing-retro.md' } };
  writeFileSync(configPath, JSON.stringify(config));
  const result = f.run('quality');
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, /配置/);
  assert.deepEqual(f.run('runs').raw, []);
  assert.equal(readFileSync(f.trace, 'utf8'), '');
});

await test('retro CLI 兼容旧运行、未知运行及不合资格的运行', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
  ]);
  assert.equal(f.run('retro', 'unknown').code, 2);
  assert.match(f.run('show', 'unknown', '--retro').stderr, /运行不存在/);
  const quality = f.run('quality');
  assert.equal(f.run('retro', String(quality.data.runId)).code, 2);
  assert.equal(
    f.run('show', String(quality.data.runId), '--retro').data.status,
    'none',
  );
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const db = new DatabaseSync(join(f.home, '.sofa', 'sofa.db'));
  try {
    const row = object(
      db.prepare('SELECT config FROM executions WHERE run_id = ?').get(runId),
    );
    const config = object(JSON.parse(String(row.config)));
    const roles = object(config.roles);
    delete roles.retro;
    config.roles = roles;
    db.prepare('UPDATE executions SET config = ? WHERE run_id = ?').run(
      JSON.stringify(config),
      runId,
    );
  } finally {
    db.close();
  }
  assert.equal(f.run('show', runId, '--retro').data.status, 'none');
  const requested = f.run('retro', runId);
  assert.equal(requested.code, 2, requested.stderr);
  assert.match(requested.stderr, /缺少已校验的 retro 配置快照/);
});

await test('retro CLI 忽略临时工件、优先正式报告，并具体诊断损坏与越界工件', (t) => {
  const f = setup(t, []);
  const run = f.run('quality');
  assert.equal(run.code, 0, run.stderr);
  const runId = String(run.data.runId);
  const directory = join(f.home, '.sofa', 'runs', runId, 'retro');
  mkdirSync(directory);
  writeFileSync(join(directory, '.report.json.incomplete.tmp'), '{');
  assert.equal(f.run('show', runId, '--retro', '--json').data.status, 'none');
  const statePath = join(directory, 'state.json');
  writeFileSync(statePath, '{');
  const badState = f.run('show', runId, '--retro');
  assert.notEqual(badState.code, 0);
  assert.match(badState.stderr, /state\.json/);
  const envelope = {
    version: 1,
    runId,
    role: 'retro',
    claimId: 'claim',
    completedAt: new Date().toISOString(),
    result: {
      role: 'retro',
      summary: '调查完成',
      report: '实际零建议报告',
      findings: [],
    },
    evidence: { threads: [], contents: [], references: [], gaps: [] },
  };
  const reportPath = join(directory, 'report.json');
  writeFileSync(reportPath, JSON.stringify(envelope));
  assert.equal(f.run('show', runId).code, 0);
  assert.equal(f.run('show', runId, '--retro').data.status, 'reported');
  writeFileSync(reportPath, JSON.stringify({ ...envelope, result: {} }));
  const invalidReport = f.run('show', runId, '--retro');
  assert.notEqual(invalidReport.code, 0);
  assert.match(invalidReport.stderr, /report\.json/);
  writeFileSync(
    reportPath,
    JSON.stringify({ ...envelope, evidence: '损坏的证据清单' }),
  );
  const invalidEvidence = f.run('show', runId, '--retro');
  assert.notEqual(invalidEvidence.code, 0);
  assert.match(invalidEvidence.stderr, /report\.json/);
  rmSync(reportPath);
  rmSync(statePath);
  symlinkSync(join(f.checkout, 'README.md'), reportPath);
  const linked = f.run('show', runId, '--retro');
  assert.notEqual(linked.code, 0);
  assert.match(linked.stderr, /report\.json/);
  rmSync(reportPath);
  rmSync(directory, { recursive: true });
  symlinkSync(f.checkout, directory);
  const escaped = f.run('show', runId, '--retro');
  assert.notEqual(escaped.code, 0);
  assert.match(escaped.stderr, /超出运行目录/);
  assert.equal(
    readFileSync(join(f.checkout, 'README.md'), 'utf8'),
    '初始文档\n',
  );
});

await test('retro CLI 对修复耗尽的成功收尾 build 可执行，并保留后台执行错误', async (t) => {
  const f = setup(
    t,
    [
      { role: 'builder', output: builder('完成', '实现功能') },
      { role: 'reviewer', output: review(false) },
      { role: 'retro', fail: true },
      {
        role: 'retro',
        output: {
          summary: '补跑完成',
          report: '明确失败后重新调查。',
          findings: [],
        },
      },
    ],
    0,
  );
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 1, built.stderr);
  assert.equal(built.data.status, 'completed');
  assert.equal(built.data.acceptance, 'failed');
  const runId = String(built.data.runId);
  assert.equal(f.run('retro', runId).code, 0);
  let shown = f.run('show', runId, '--retro');
  for (let i = 0; i < 100 && shown.data.status !== 'failed'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    shown = f.run('show', runId, '--retro');
  }
  assert.equal(shown.data.status, 'failed', JSON.stringify(shown.data));
  assert.match(String(object(shown.data.state).error), /提前结束|子进程失败/);
  const failedClaim = object(shown.data.state).claimId;
  const regular = f.run('show', runId);
  assert.equal(regular.data.acceptance, 'failed');
  assert.equal(object(regular.data.retro).status, 'failed');
  const actual = await retroReport(f, runId);
  assert.notEqual(actual.claimId, failedClaim);
  assert.equal(object(actual.result).report, '明确失败后重新调查。');
});

await test('retro CLI 拒绝最终资源收尾或收尾记录发布失败的 build', async (t) => {
  for (const failure of ['database', 'lock', 'completion']) {
    await t.test(failure, (t) => {
      const f = setup(t, [
        { role: 'builder', output: builder('完成', '实现功能') },
        { role: 'reviewer', output: review() },
      ]);
      Object.assign(f.env, {
        NODE_OPTIONS: `${backgroundControl} --import=${resolve('scripts/fixtures/cleanup-failure.ts')}`,
        SOFA_FIXTURE_CLEANUP_FAILURE: failure,
      });
      const built = f.run('build', '实施任务');
      assert.equal(built.code, 1, built.stderr);
      assert.equal(built.data.status, 'interrupted');
      assert.equal(built.data.acceptance, 'passed');
      assert.match(JSON.stringify(built.data.cleanupErrors), /注入.*失败/);
      const runId = String(built.data.runId);
      const requested = f.run('retro', runId);
      assert.equal(requested.code, 2, requested.stderr);
      assert.match(requested.stderr, /成功收尾/);
      assert.equal(f.run('show', runId, '--retro').data.status, 'none');
    });
  }
});

await test('retro CLI 对缺少或不匹配当前执行的收尾记录明确拒绝，查询仍兼容', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const shown = f.run('show', runId);
  const executionId = String(object(array(shown.data.executions).at(-1)).id);
  const path = join(
    f.home,
    '.sofa',
    'runs',
    runId,
    `host-completed.${executionId}.json`,
  );
  const completion = object(JSON.parse(readFileSync(path, 'utf8')));
  assert.equal(
    completion.executionId,
    object(array(shown.data.executions).at(-1)).id,
  );
  writeFileSync(
    path,
    JSON.stringify({ ...completion, executionId: 'prior-execution' }),
  );
  assert.equal(f.run('retro', runId).code, 2);
  rmSync(path);
  const requested = f.run('retro', runId);
  assert.equal(requested.code, 2, requested.stderr);
  assert.match(requested.stderr, /缺少成功收尾记录/);
  assert.equal(f.run('show', runId, '--retro').data.status, 'none');
  assert.equal(f.run('show', runId).data.acceptance, 'passed');
});

await test('retro CLI 收尾记录发布失败后可恢复原运行并取得报告', async (t) => {
  for (const acceptance of ['passed', 'failed']) {
    await t.test(acceptance, async (t) => {
      const f = setup(
        t,
        [
          { role: 'builder', output: builder('完成', '实现功能') },
          { role: 'reviewer', output: review(acceptance === 'passed') },
          {
            role: 'retro',
            output: {
              summary: '复盘完成',
              report: '原运行恢复收尾后的报告。',
              findings: [],
            },
          },
        ],
        0,
      );
      Object.assign(f.env, {
        NODE_OPTIONS: `${backgroundControl} --import=${resolve('scripts/fixtures/cleanup-failure.ts')}`,
        SOFA_FIXTURE_CLEANUP_FAILURE: 'completion',
      });
      const built = f.run('build', '实施任务');
      assert.equal(built.code, 1, built.stderr);
      assert.equal(built.data.status, 'interrupted');
      const runId = String(built.data.runId);
      assert.equal(f.run('retro', runId).code, 2);
      const before = f.run('show', runId).data;
      const head = f.git('rev-parse', 'HEAD');
      config(f, { maxRepairRounds: 9 });
      Object.assign(f.env, { SOFA_FIXTURE_CLEANUP_FAILURE: '' });
      const resumed = f.run('resume', runId);
      assert.equal(
        resumed.code,
        acceptance === 'passed' ? 0 : 1,
        resumed.stderr,
      );
      assert.equal(resumed.data.runId, runId);
      assert.equal(resumed.data.status, 'completed');
      assert.equal(resumed.data.acceptance, acceptance);
      const after = f.run('show', runId).data;
      assert.deepEqual(after.stages, before.stages);
      assert.equal(array(after.executions).length, 2);
      assert.equal(f.git('rev-parse', 'HEAD'), head);
      const completion = object(
        JSON.parse(
          readFileSync(
            join(
              f.home,
              '.sofa',
              'runs',
              runId,
              `host-completed.${String(object(array(after.executions).at(-1)).id)}.json`,
            ),
            'utf8',
          ),
        ),
      );
      assert.equal(
        completion.executionId,
        object(array(after.executions).at(-1)).id,
      );
      assert.equal(f.run('resume', runId).code, 2);
      let shown = f.run('retro', runId);
      assert.equal(shown.code, 0, shown.stderr);
      for (let i = 0; i < 100 && shown.data.status !== 'reported'; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        shown = f.run('show', runId, '--retro', '--json');
      }
      assert.equal(shown.data.status, 'reported', JSON.stringify(shown.data));
      assert.equal(
        object(object(shown.data.report).result).report,
        '原运行恢复收尾后的报告。',
      );
    });
  }
});

await test('retro CLI 兼容旧版共享收尾记录且优先使用执行专属记录', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: {
        summary: '复盘完成',
        report: '旧版收尾记录的报告。',
        findings: [],
      },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const executionId = String(
    object(array(f.run('show', runId).data.executions).at(-1)).id,
  );
  const root = join(f.home, '.sofa', 'runs', runId);
  const path = join(root, `host-completed.${executionId}.json`);
  const completion = readFileSync(path, 'utf8');
  const legacy = join(root, 'host-completed.json');
  writeFileSync(legacy, '{损坏的旧版共享记录');
  assert.equal(f.run('resume', runId).code, 2);
  rmSync(path);
  const corrupted = f.run('retro', runId);
  assert.equal(corrupted.code, 1);
  assert.match(corrupted.stderr, /无法读取运行收尾工件.*host-completed\.json/);
  writeFileSync(legacy, completion);
  assert.equal(f.run('resume', runId).code, 2);
  let shown = f.run('retro', runId);
  assert.equal(shown.code, 0, shown.stderr);
  for (let i = 0; i < 100 && shown.data.status !== 'reported'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    shown = f.run('show', runId, '--retro', '--json');
  }
  assert.equal(shown.data.status, 'reported', JSON.stringify(shown.data));
  assert.equal(
    object(object(shown.data.report).result).report,
    '旧版收尾记录的报告。',
  );
});

await test('retro CLI 恢复收尾后不受旧执行晚到发布影响', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: {
        summary: '复盘完成',
        report: '恢复成功后的报告。',
        findings: [],
      },
    },
  ]);
  const pause = join(f.root, 'completion-pause');
  const child = spawn(process.execPath, [cli, 'build', '实施任务'], {
    cwd: f.checkout,
    env: {
      ...f.env,
      NODE_OPTIONS: `${backgroundControl} --import=${resolve('scripts/fixtures/cleanup-failure.ts')}`,
      SOFA_FIXTURE_COMPLETION_PAUSE: pause,
    },
  });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    await closed;
  });
  let stdout = '',
    stderr = '';
  child.stdout.on('data', (data: Buffer) => {
    stdout += data.toString();
  });
  child.stderr.on('data', (data: Buffer) => {
    stderr += data.toString();
  });
  for (let i = 0; i < 500 && !existsSync(`${pause}.ready`); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(existsSync(`${pause}.ready`), stderr);
  const runId = String(object(array(f.run('runs').raw)[0]).id);
  const before = f.run('show', runId).data;
  // A 已解锁但尚未发布；B 按原 ID 恢复并先完成收尾。
  const resumed = f.run('resume', runId);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(resumed.data.runId, runId);
  assert.equal(f.run('resume', runId).code, 2);
  writeFileSync(`${pause}.release`, '允许 A 发布');
  assert.equal((await closed)[0], 0, stderr);
  assert.equal(object(JSON.parse(stdout)).runId, runId);
  const after = f.run('show', runId).data;
  assert.deepEqual(after.stages, before.stages);
  assert.equal(array(after.executions).length, 2);
  let shown = f.run('retro', runId);
  assert.equal(shown.code, 0, shown.stderr);
  for (let i = 0; i < 100 && shown.data.status !== 'reported'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    shown = f.run('show', runId, '--retro', '--json');
  }
  assert.equal(shown.data.status, 'reported', JSON.stringify(shown.data));
  assert.equal(
    object(object(shown.data.report).result).report,
    '恢复成功后的报告。',
  );
  assert.equal(f.run('resume', runId).code, 2);
});

await test('retro CLI 首次请求跨越恢复时拒绝旧快照且不消耗认领', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: {
        summary: '完成',
        report: '最新执行收尾后的报告。',
        findings: [],
      },
    },
  ]);
  function start(args: string[], variable: string, name: string) {
    const pause = join(f.root, name);
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: f.checkout,
      env: {
        ...f.env,
        NODE_OPTIONS: `${backgroundControl} --import=${resolve('scripts/fixtures/cleanup-failure.ts')}`,
        [variable]: pause,
      },
    });
    let stdout = '',
      stderr = '';
    child.stdout.on('data', (data: Buffer) => {
      stdout += data.toString();
    });
    child.stderr.on('data', (data: Buffer) => {
      stderr += data.toString();
    });
    const closed = once(child, 'close');
    t.after(async () => {
      if (child.exitCode === null) child.kill('SIGKILL');
      await closed;
    });
    return {
      async ready() {
        for (let i = 0; i < 500 && !existsSync(`${pause}.ready`); i++)
          await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok(existsSync(`${pause}.ready`), stderr);
      },
      release() {
        writeFileSync(`${pause}.release`, '继续');
      },
      async result() {
        const result: unknown[] = await closed;
        return { code: result[0], stdout, stderr };
      },
    };
  }
  const original = start(
    ['build', '实施任务'],
    'SOFA_FIXTURE_COMPLETION_PAUSE',
    'original',
  );
  await original.ready();
  const runId = String(object(array(f.run('runs').raw)[0]).id);
  const request = start(
    ['retro', runId],
    'SOFA_FIXTURE_RETRO_PAUSE',
    'request',
  );
  await request.ready();
  const resume = start(
    ['resume', runId],
    'SOFA_FIXTURE_RESUME_PAUSE',
    'resume',
  );
  await resume.ready();
  // retro 已读到 A；B 已追加 running 执行，此时才允许 A 发布成功事实。
  assert.equal(f.run('show', runId).data.status, 'running');
  original.release();
  assert.equal((await original.result()).code, 0);
  request.release();
  const rejected = await request.result();
  assert.equal(rejected.code, 2, rejected.stderr);
  assert.match(rejected.stderr, /成功收尾/);
  assert.equal(f.run('show', runId, '--retro').data.status, 'none');
  resume.release();
  assert.equal((await resume.result()).code, 0);
  let shown = f.run('retro', runId);
  assert.equal(shown.code, 0, shown.stderr);
  for (let i = 0; i < 100 && shown.data.status !== 'reported'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    shown = f.run('show', runId, '--retro', '--json');
  }
  assert.equal(shown.data.status, 'reported', JSON.stringify(shown.data));
  assert.equal(
    object(object(shown.data.report).result).report,
    '最新执行收尾后的报告。',
  );
});

await test('retro CLI 拒绝技术中断，原运行恢复并成功收尾后允许执行', async (t) => {
  const f = setup(t, [
    { role: 'builder', threadId: 'before-resume', fail: true },
    {
      role: 'builder',
      threadId: 'after-resume',
      output: builder('恢复完成', '恢复实现'),
    },
    { role: 'reviewer', threadId: 'after-resume', output: review() },
    {
      role: 'retro',
      output: {
        summary: '复盘完成',
        report: '包含恢复前后会话。',
        findings: [],
      },
    },
  ]);
  const interrupted = f.run('build', '实施任务');
  assert.equal(interrupted.data.status, 'interrupted');
  const runId = String(interrupted.data.runId);
  assert.equal(f.run('retro', runId).code, 2);
  assert.equal(f.run('show', runId, '--retro').data.status, 'none');
  // 模拟宿主崩溃留下的旧 execution 状态；resume 成功不改写历史执行。
  const db = new DatabaseSync(join(f.home, '.sofa', 'sofa.db'));
  try {
    db.prepare('UPDATE executions SET status = ? WHERE run_id = ?').run(
      'running',
      runId,
    );
  } finally {
    db.close();
  }
  const resumed = f.run('resume', runId);
  assert.equal(resumed.code, 0, resumed.stderr);
  const requested = f.run('retro', runId);
  assert.equal(requested.code, 0, requested.stderr);
  let shown = requested;
  for (let i = 0; i < 100 && shown.data.status !== 'reported'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    shown = f.run('show', runId, '--retro', '--json');
  }
  assert.equal(shown.data.status, 'reported', JSON.stringify(shown.data));
  const evidence = object(object(shown.data.report).evidence);
  assert.deepEqual(
    array(evidence.threads).map((value) => object(value).threadId),
    ['before-resume', 'after-resume'],
  );
});

async function backgroundReady(predicate: () => boolean) {
  for (let i = 0; i < 250; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(predicate(), '等待后台状态超时');
}
function backgroundCli(
  f: ReturnType<typeof setup>,
  t: { after(fn: () => void | Promise<void>): void },
  args: string[],
  extra: Record<string, string> = {},
) {
  const child = spawn(process.execPath, [cli, ...args], {
    cwd: f.checkout,
    env: {
      ...f.env,
      NODE_OPTIONS: backgroundControl,
      ...extra,
    },
  });
  let stdout = '',
    stderr = '';
  child.stdout.on('data', (data: Buffer) => {
    stdout += data.toString();
  });
  child.stderr.on('data', (data: Buffer) => {
    stderr += data.toString();
  });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    await closed;
  });
  return {
    async result() {
      const result: unknown[] = await closed;
      assert.equal(result[0], 0, stderr);
      return object(JSON.parse(stdout) as unknown);
    },
  };
}
function retroExecutors(f: ReturnType<typeof setup>) {
  return readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => object(JSON.parse(line) as unknown))
    .filter(
      (entry) => entry.role === 'retro' && entry.method === 'thread/start',
    );
}
function stopExecutor(entry: Record<string, unknown>) {
  for (const pid of [entry.parentPid, entry.pid]) {
    try {
      process.kill(Number(pid), 'SIGKILL');
    } catch (cause) {
      if (!(
        cause instanceof Error &&
        'code' in cause &&
        cause.code === 'ESRCH'
      ))
        throw cause;
    }
  }
}
function assertRetroViews(
  f: ReturnType<typeof setup>,
  runId: string,
  status: string,
) {
  const shown = f.run('show', runId, '--retro', '--json');
  assert.equal(shown.code, 0, shown.stderr);
  assert.equal(shown.data.status, status, JSON.stringify(shown.data));
  assert.deepEqual(f.run('show', runId, '--retro').data, shown.data);
  assert.deepEqual(f.run('show', runId, '--json').data.retro, shown.data);
  return shown.data;
}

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
      await backgroundReady(
        () =>
          f.run('show', runId, '--retro', '--json').data.status === 'reported',
      );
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
      await backgroundReady(
        () => f.run('show', runId, '--retro').data.status === 'reported',
      );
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
      await backgroundReady(
        () => f.run('show', runId, '--retro').data.status === status,
      );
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
        await backgroundReady(
          () => f.run('show', runId, '--retro').data.status === 'reported',
        );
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
  await backgroundReady(
    () => f.run('show', runId, '--retro').data.status === 'reported',
  );
  const other = f.run('plan', '规划任务');
  assert.equal(other.code, 0, other.stderr);
  assertRetroViews(f, String(other.data.runId), 'none');
  assert.equal(retroExecutors(f).length, 1);
});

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
  const lease = join(directory, `.executor.${String(state.lease)}.lock`);
  const before = readFileSync(join(directory, 'state.json'), 'utf8');
  // 模拟无法访问执行锁；不能将未知状态视为进程退出。
  renameSync(lease, `${lease}.unavailable`);
  assertRetroViews(f, runId, 'unknown');
  assert.deepEqual(f.run('retro', runId).data, {
    ...active,
    status: 'unknown',
  });
  assert.equal(readFileSync(join(directory, 'state.json'), 'utf8'), before);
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

await test('retro CLI 启动失败记录具体原因并允许按原运行补跑', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: { summary: '补跑', report: '启动失败后补跑成功', findings: [] },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const failed = await backgroundCli(f, t, ['retro', runId], {
    SOFA_FIXTURE_BACKGROUND_SPAWN: '1',
  }).result();
  assert.equal(failed.status, 'failed');
  assert.match(
    String(object(failed.state).error),
    /后台启动失败.*注入后台进程启动失败/,
  );
  assertRetroViews(f, runId, 'failed');
  assert.equal(retroExecutors(f).length, 0);
  const report = await retroReport(f, runId);
  assert.notEqual(report.claimId, object(failed.state).claimId);
  assert.equal(object(report.result).report, '启动失败后补跑成功');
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
      (name) => name.startsWith('.report.json.') && name.endsWith('.tmp'),
    ),
  );
  assert.equal(existsSync(join(directory, 'report.json')), false);
  const pending = assertRetroViews(f, runId, 'running');
  assert.equal(pending.report, null);
  assert.deepEqual(f.run('retro', runId).data, pending);
  writeFileSync(`${pause}.release`, '继续');
  await backgroundReady(
    () => f.run('show', runId, '--retro').data.status === 'reported',
  );
  const shown = assertRetroViews(f, runId, 'reported');
  assert.equal(
    object(object(shown.report).result).report,
    '原子发布的实际正文',
  );
  assert.equal(
    object(JSON.parse(readFileSync(join(directory, 'state.json'), 'utf8')))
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

await test('retro CLI 在请求进程退出且后台入口尚未就绪时仍复用认领', async (t) => {
  const executor: { pid?: number } = {};
  t.after(() => {
    if (executor.pid)
      stopExecutor({ parentPid: executor.pid, pid: executor.pid });
  });
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: { summary: '完成', report: '交接后的正式报告', findings: [] },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const pause = join(f.root, 'entry');
  const requested = await backgroundCli(f, t, ['retro', runId], {
    SOFA_FIXTURE_BACKGROUND_ENTRY: pause,
  }).result();
  await backgroundReady(() => existsSync(`${pause}.ready`));
  executor.pid = Number(readFileSync(`${pause}.ready`, 'utf8'));
  assert.equal(retroExecutors(f).length, 0);
  assert.equal(requested.status, 'running');
  assert.deepEqual(
    f.run('retro', runId).data,
    assertRetroViews(f, runId, 'running'),
  );
  writeFileSync(`${pause}.release`, '继续');
  const report = await retroReport(f, runId);
  assert.equal(object(report.result).report, '交接后的正式报告');
  assert.equal(retroExecutors(f).length, 1);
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

await test('retro CLI 通过 pnpm dev 源码入口启动后台角色并取得正式报告', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: { summary: '完成', report: '源码模式的正式报告', findings: [] },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  const request = spawnSync(
    'pnpm',
    ['--dir', resolve('.'), 'dev', 'retro', runId],
    {
      cwd: f.checkout,
      env: f.env,
      encoding: 'utf8',
      timeout: 20000,
    },
  );
  assert.ifError(request.error);
  assert.equal(request.status, 0, request.stderr);
  await backgroundReady(() =>
    ['reported', 'failed', 'interrupted'].includes(
      String(f.run('show', runId, '--retro').data.status),
    ),
  );
  const shown = assertRetroViews(f, runId, 'reported');
  assert.equal(
    object(object(shown.report).result).report,
    '源码模式的正式报告',
  );
  assert.equal(retroExecutors(f).length, 1);
});

await test('retro CLI 进程创建成功但后台入口缺失时记录具体错误且可补跑', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    {
      role: 'retro',
      output: { summary: '补跑', report: '入口修复后的正式报告', findings: [] },
    },
  ]);
  const built = f.run('build', '实施任务');
  assert.equal(built.code, 0, built.stderr);
  const runId = String(built.data.runId);
  await backgroundCli(f, t, ['retro', runId], {
    SOFA_FIXTURE_BACKGROUND_MISSING: '1',
  }).result();
  await backgroundReady(
    () => f.run('show', runId, '--retro').data.status === 'failed',
  );
  const failed = assertRetroViews(f, runId, 'failed');
  assert.match(String(object(failed.state).error), /后台启动失败/);
  assert.match(String(object(failed.state).error), /MODULE_NOT_FOUND/);
  assert.match(
    String(object(failed.state).error),
    /background-main\.js\.missing\.js/,
  );
  assert.equal(retroExecutors(f).length, 0);
  const report = await retroReport(f, runId);
  assert.notEqual(report.claimId, object(failed.state).claimId);
  assert.equal(object(report.result).report, '入口修复后的正式报告');
});

await test('retro CLI 区分后台入口未处理异常与没有错误依据的进程中断', async (t) => {
  for (const outcome of ['throw', 'kill', 'quiet']) {
    await t.test(outcome, async (t) => {
      const f = setup(t, [
        { role: 'builder', output: builder('完成', '实现功能') },
        { role: 'reviewer', output: review() },
        {
          role: 'retro',
          output: {
            summary: '补跑',
            report: '入口退出后补跑成功',
            findings: [],
          },
        },
      ]);
      const built = f.run('build', '实施任务');
      assert.equal(built.code, 0, built.stderr);
      const runId = String(built.data.runId);
      await backgroundCli(f, t, ['retro', runId], {
        SOFA_FIXTURE_BACKGROUND_ENTRY_OUTCOME: outcome,
      }).result();
      const status = outcome === 'throw' ? 'failed' : 'interrupted';
      await backgroundReady(
        () => f.run('show', runId, '--retro').data.status === status,
      );
      const stopped = assertRetroViews(f, runId, status);
      if (outcome === 'throw')
        assert.match(
          String(object(stopped.state).error),
          /注入后台入口初始化异常/,
        );
      else assert.equal(object(stopped.state).error, null);
      assert.equal(retroExecutors(f).length, 0);
      const report = await retroReport(f, runId);
      assert.notEqual(report.claimId, object(stopped.state).claimId);
      assert.equal(object(report.result).report, '入口退出后补跑成功');
    });
  }
});
