import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { array, issue, object, setup, stages } from './fixtures/harness.ts';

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
