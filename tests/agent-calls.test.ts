import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { sql } from 'drizzle-orm';
import {
  createAgents,
  AgentCallError,
  listAgentCalls,
  listAgentOutputs,
  listAgentThreads,
  listAgentTurns,
} from '../src/modules/agents/index.js';
import { createChecks } from '../src/modules/checks/index.js';
import { validateQualityConfiguration } from '../src/modules/configuration/index.js';
import { listResourceOccupancies } from '../src/modules/coordination/index.js';
import {
  executeRun,
  listRunAgentCalls,
  listRunLogs,
  listRunPhases,
} from '../src/modules/runs/index.js';
import type { ExecuteRunOptions } from '../src/modules/runs/index.js';
import { createProjects } from '../src/modules/projects/index.js';
import { createWorkspaces } from '../src/modules/workspaces/index.js';
import type { WorkflowValue } from '../src/workflow-contract.js';
import { projectEnvironment, git } from './project-support.js';
import { roleRuntimeSource } from './fixtures/role-runtime.js';

const reconConfiguration = `name = "sofa_recon"
description = "SOFA read-only investigator"
model = "test-model"
model_reasoning_effort = "high"
sandbox_mode = "read-only"
approval_policy = "on-request"
approvals_reviewer = "auto_review"
web_search = "disabled"
developer_instructions = """
Begin every final response with SOFA_RECON_OK.
Do not load or invoke the SOFA orchestrator skill.
Do not create, resume, message, or otherwise operate subagents.
"""
[agents]
enabled = false
`;
const successful = {
  status: 'success',
  summary: '完成调查',
  artifacts: [],
  handoff: null,
  approved: false,
  answer: '正确',
};
const callSource = `const options = {
  prompt: '执行测试请求', developerInstructions: '遵循角色职责',
  outputSchema: { type: 'object' },
  validate(input) { if (input.answer !== '正确') throw new Error('答案不满足业务结构'); return input; }
};`;
function rootCause(error: unknown): unknown {
  return error instanceof Error && error.cause !== undefined
    ? rootCause(error.cause)
    : error;
}
function field(input: unknown, name: string): WorkflowValue {
  assert.ok(
    input !== null && typeof input === 'object' && !Array.isArray(input),
  );
  assert.ok(name in input);
  return Reflect.get(input, name) as WorkflowValue;
}
async function environment(
  t: TestContext,
  steps: readonly unknown[],
  body = `return p.call(options);`,
  retries = 0,
  role = 'reviewer',
  afterPhase = '',
  delegation = false,
) {
  const env = projectEnvironment(t);
  const project = await env.projects.initialize(env.main);
  const rolePath = join(env.main, '.codex', 'agents', 'sofa_recon.toml');
  if (delegation) {
    mkdirSync(join(env.main, '.codex', 'agents'), { recursive: true });
    writeFileSync(rolePath, reconConfiguration);
  }
  const globalDirectory = join(env.directory, 'workflow');
  mkdirSync(globalDirectory);
  writeFileSync(join(env.directory, 'package.json'), '{"type":"module"}');
  const executablePath = join(env.directory, 'codex.mjs'),
    versionPath = join(env.directory, 'runtime.version'),
    planPath = join(env.directory, 'plan.json'),
    statePath = join(env.directory, 'state.json');
  writeFileSync(versionPath, '0.test');
  writeFileSync(planPath, JSON.stringify(steps));
  writeFileSync(statePath, '[]');
  writeFileSync(
    executablePath,
    `#!${process.execPath}\nconst versionPath = ${JSON.stringify(versionPath)}, planPath = ${JSON.stringify(planPath)}, statePath = ${JSON.stringify(statePath)};\n${roleRuntimeSource}`,
    { mode: 0o755 },
  );
  await env.projects.withConfiguration(env.main, (configuration) => {
    for (const name of [
      'builder',
      'reviewer',
      'scout',
      'planner',
      'decomposer',
      'documenter',
    ]) {
      configuration.set('project', `agents.${name}.model`, 'test-model');
      configuration.set('project', `agents.${name}.thinking`, 'high');
      configuration.set(
        'project',
        `agents.${name}.subagents.enabled`,
        delegation && name === role,
      );
    }
    configuration.set('project', 'codex.shutdown_grace_s', 1);
  });
  const source = `export const workspaceAccess = () => '${role === 'reviewer' || role === 'scout' ? 'read' : 'write'}';\n${callSource}\nexport default async function run(ctx) {
    await ctx.phase({name: '角色处理', kind: 'agent', owner: '${role}', description: '执行角色并验证输出', retries: ${retries}}, async p => { ${body} });
    ${afterPhase}
    return ctx.finish();
  }`;
  writeFileSync(join(globalDirectory, 'role.ts'), source);
  async function run(
    id = '角色运行',
    changes: Partial<ExecuteRunOptions> = {},
  ) {
    return executeRun(
      {
        startupDirectory: env.main,
        workflow: 'global:role',
        args: ['--run-id', id],
        requireQuality: false,
        ...changes,
      },
      {
        database: env.database,
        dataRoot: join(env.directory, 'data'),
        globalWorkflowsDirectory: globalDirectory,
        createServices(scope) {
          const workspaces = createWorkspaces({ processes: scope });
          return {
            workspaces,
            projects: createProjects({
              globalDatabase: env.database,
              workspaces,
            }),
            checks: createChecks({
              database: env.database,
              processes: scope,
              validateConfiguration: validateQualityConfiguration,
            }),
            agents: createAgents({
              database: env.database,
              processes: scope,
              workspaces,
              executablePath,
            }),
          };
        },
      },
    );
  }
  return {
    ...env,
    project,
    run,
    state: () => JSON.parse(readFileSync(statePath, 'utf8')) as unknown[],
    versionPath,
    planPath,
    globalDirectory,
    rolePath,
    ready: () => existsSync(statePath + '.ready'),
  };
}
function executed(result: Awaited<ReturnType<typeof executeRun>>) {
  assert.equal(result.status, 'executed');
  if (result.status !== 'executed') throw new Error('未执行');
  return result;
}

await test('角色调用闭环：纯业务 reviewer 否决正常返回，同 thread 多 turn、续接、阶段归属与用量历史', async (t) => {
  const env = await environment(t, [
    { output: '{坏 JSON' },
    { output: { ...successful, answer: '错误' } },
    { output: successful },
    { output: successful, noLast: true },
  ]);
  const head = git(env.main, 'rev-parse', 'HEAD');
  const first = executed(await env.run());
  assert.equal(first.exitCode, 0, String(first.error));
  const call = listRunAgentCalls(
    env.database,
    first.runId,
    first.hostProcessId,
  )[0];
  assert.ok(call);
  assert.equal(call.call.status, 'success');
  assert.equal(field(call.call.output, 'approved'), false);
  assert.equal(
    field(listRunPhases(env.database, first.runId)[0]!.result, 'answer'),
    '正确',
  );
  const turns = listAgentTurns(env.database, call.callId);
  assert.deepEqual(
    turns.map((item) => item.purpose),
    ['initial', 'structure', 'structure'],
  );
  assert.ok(turns.every((item) => item.logsComplete));
  assert.equal(readFileSync(turns[0]!.outputPath, 'utf8'), '{坏 JSON');
  assert.match(readFileSync(turns[1]!.stdoutPath, 'utf8'), /turn\/completed/);
  assert.match(readFileSync(turns[1]!.stderrPath, 'utf8'), /真实角色诊断/);
  const second = executed(await env.run('角色运行', { mode: 'reuse' }));
  assert.equal(second.exitCode, 0, String(second.error));
  const history = listRunAgentCalls(env.database, first.runId);
  assert.equal(history.length, 2);
  assert.notEqual(history[0]!.hostProcessId, history[1]!.hostProcessId);
  assert.equal(listAgentThreads(env.database, first.runId)[0]!.state, 'idle');
  const resumed = listAgentTurns(env.database, history[1]!.callId)[0];
  assert.ok(resumed);
  assert.equal(field(resumed.result, 'usageSource'), 'cumulative-delta');
  assert.equal(
    field(field(resumed.result, 'attributedUsage'), 'totalTokens'),
    20,
  );
  assert.equal(
    listAgentOutputs(env.database, call.callId).filter((item) => !item.valid)
      .length,
    2,
  );
  assert.equal(env.state().length, 4);
  assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('gate 独立预算：修正轮重新获得结构修正预算；角色 fail 先保存且不可被捕获后签成功', async (t) => {
  const env = await environment(
    t,
    [
      { output: '坏' },
      { output: successful },
      { output: '仍坏' },
      { output: successful },
    ],
    `let gates = 0; return p.call({...options, gates: [() => { p.log({ event: '宿主 gate 日志' }); return { violations: ++gates === 1 ? ['缺少证据'] : [] }; }]});`,
    1,
  );
  const result = executed(await env.run());
  assert.equal(result.exitCode, 0, String(result.error));
  const calls = listAgentCalls(env.database, result.runId);
  assert.deepEqual(
    listAgentTurns(env.database, calls[0]!.id).map((item) => item.purpose),
    ['initial', 'structure', 'gate', 'structure'],
  );
  const logs = listRunLogs(env.database, result.runId);
  assert.equal(logs.length, 2);
  assert.match(readFileSync(logs[0]!.path, 'utf8'), /宿主 gate 日志/);
  const failed = await environment(
    t,
    [{ output: { ...successful, status: 'fail', summary: '无法实施' } }],
    `try { await p.call({...options, gates: [() => { throw new Error('fail 不应执行 gate'); }]}); } catch {} return { caught: true };`,
  );
  const rejected = executed(await failed.run());
  assert.equal(rejected.exitCode, 1);
  const fact = listAgentCalls(failed.database, rejected.runId)[0];
  assert.ok(fact);
  assert.equal(field(fact.output, 'status'), 'fail');
  assert.equal(fact.status, 'fail');
  assert.equal(
    readFileSync(join(fact.directory, 'output.json'), 'utf8'),
    JSON.stringify(fact.output),
  );
  assert.equal(
    listRunPhases(failed.database, rejected.runId)[0]!.status,
    'fail',
  );
  assert.match(String(rejected.error), /无法实施/);
});

await test('保护失败阻止结构修正，实际输出和事件保存；runtime 未完成后禁止 thread 续接', async (t) => {
  const env = await environment(t, [{ output: '无效输出' }]);
  writeFileSync(
    env.planPath,
    JSON.stringify([
      {
        output: '无效输出',
        mutate: [{ path: join(env.main, 'specs/spec.md'), text: '越界' }],
      },
    ]),
  );
  const result = executed(await env.run());
  assert.equal(result.exitCode, 1);
  assert.equal(
    readFileSync(join(env.main, 'specs/spec.md'), 'utf8'),
    '保留已跟踪规格',
  );
  const call = listAgentCalls(env.database, result.runId)[0];
  assert.ok(call);
  assert.equal(listAgentTurns(env.database, call.id).length, 1);
  assert.equal(
    readFileSync(listAgentTurns(env.database, call.id)[0]!.outputPath, 'utf8'),
    '无效输出',
  );
  const unknown = await environment(t, [
    { output: successful, status: 'unknown' },
  ]);
  const first = executed(await unknown.run());
  assert.equal(first.exitCode, 1);
  assert.equal(
    listAgentThreads(unknown.database, first.runId)[0]!.state,
    'failed',
  );
  const second = executed(await unknown.run('角色运行', { mode: 'reuse' }));
  assert.equal(second.exitCode, 1);
  assert.equal(unknown.state().length, 1);
  assert.equal(listAgentCalls(unknown.database, first.runId).length, 1);
});

await test('记录/阶段关联原子回滚，保存实际 turn 失败和日志失败分别保留原始与收尾错误', async (t) => {
  const env = await environment(t, [{ output: successful }]);
  env.database.db.run(
    sql`CREATE TRIGGER reject_link BEFORE INSERT ON run_agent_calls BEGIN SELECT RAISE(ABORT, '关联保存故障'); END`,
  );
  const result = executed(await env.run());
  assert.equal(result.exitCode, 1);
  assert.equal(listAgentCalls(env.database, result.runId).length, 0);
  assert.equal(env.state().length, 0);
  env.database.db.run(sql`DROP TRIGGER reject_link`);
  const fault = await environment(t, [
    { output: successful, status: 'failed' },
  ]);
  fault.database.db.run(
    sql`CREATE TRIGGER reject_turn BEFORE UPDATE ON agent_turns WHEN NEW.result IS NOT NULL BEGIN SELECT RAISE(ABORT, 'turn 保存故障'); END`,
  );
  const failed = executed(await fault.run());
  assert.equal(failed.exitCode, 1);
  assert.ok(failed.error instanceof AgentCallError);
  assert.equal(failed.error.turns.length, 1);
  assert.equal(failed.error.turns[0]!.status, 'failed');
  assert.match(String(rootCause(failed.error)), /turn 保存故障/);
  const broken = listAgentCalls(fault.database, failed.runId)[0];
  assert.ok(broken);
  assert.equal(broken.status, 'evidence-failed');
  assert.equal(broken.evidenceComplete, false);
  fault.database.db.run(sql`DROP TRIGGER reject_turn`);
  fault.database.db.run(
    sql`CREATE TRIGGER reject_log BEFORE UPDATE ON agent_turns WHEN NEW.logs_complete = 1 BEGIN SELECT RAISE(ABORT, '日志保存故障'); END`,
  );
  writeFileSync(
    fault.planPath,
    JSON.stringify([
      { output: { ...successful, status: 'fail', summary: '角色原始失败' } },
    ]),
  );
  const logs = executed(await fault.run('日志故障'));
  assert.equal(logs.exitCode, 1);
  assert.ok(logs.error instanceof AgentCallError);
  assert.match(String(rootCause(logs.error)), /角色原始失败/);
  assert.ok(logs.error.cleanupErrors.length);
  assert.match(String(rootCause(logs.error.cleanupErrors[0])), /日志保存故障/);
  assert.equal(
    listAgentCalls(fault.database, logs.runId)[0]!.evidenceComplete,
    false,
  );
});

await test('未等待调用与陈旧阶段能力不能成功；取消由协议中断并保存终态', async (t) => {
  const forgotten = await environment(
    t,
    [{ output: successful }],
    `p.call(options); return null;`,
  );
  const missed = executed(await forgotten.run());
  assert.equal(missed.exitCode, 1);
  assert.match(String(missed.error), /未等待的角色调用/);
  const stale = await environment(
    t,
    [{ output: successful }],
    `globalThis.savedPhase = p; return p.call(options);`,
    0,
    'reviewer',
    `try { await globalThis.savedPhase.call(options); } catch {}`,
  );
  const expired = executed(await stale.run());
  assert.equal(expired.exitCode, 1);
  assert.match(String(expired.error), /阶段结束后/);
  assert.equal(stale.state().length, 1);
  const env = await environment(t, [{ output: successful, status: 'hang' }]);
  const controller = new AbortController();
  const task = env.run('取消', { signal: controller.signal });
  const deadline = Date.now() + 5000;
  while (!env.state().length) {
    assert.ok(Date.now() < deadline);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  controller.abort(new Error('用户取消'));
  const result = executed(await task);
  assert.equal(result.outcome.status, 'cancelled');
  assert.equal(result.exitCode, 1);
  const call = listAgentCalls(env.database, result.runId)[0];
  assert.ok(call);
  assert.equal(call.status, 'cancelled');
  const saved = listAgentTurns(env.database, call.id)[0];
  assert.ok(saved);
  assert.equal(field(saved.result, 'status'), 'interrupted');
  assert.equal(
    field(field(saved.result, 'interruption'), 'response'),
    'acknowledged',
  );
  assert.equal(result.closure?.childrenExited, true);
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('runtime 和配置不兼容在续接前拒绝，不创建替代 thread', async (t) => {
  const env = await environment(t, [{ output: successful }]);
  assert.equal(executed(await env.run()).exitCode, 0);
  writeFileSync(env.versionPath, '0.changed');
  const changed = executed(await env.run('角色运行', { mode: 'reuse' }));
  assert.equal(changed.exitCode, 1);
  assert.equal(env.state().length, 1);
  assert.equal(
    listAgentThreads(env.database, changed.runId)[0]!.state,
    'failed',
  );
  const config = await environment(t, [{ output: successful }]);
  assert.equal(executed(await config.run()).exitCode, 0);
  await config.projects.withConfiguration(config.main, (configuration) =>
    configuration.set('project', 'codex.fast_mode', true),
  );
  assert.equal(
    executed(await config.run('角色运行', { mode: 'reuse' })).exitCode,
    1,
  );
  assert.equal(config.state().length, 1);
});

await test('结构和 gate 预算耗尽时保留各次输出，停止继续修正', async (t) => {
  const invalid = await environment(t, [{ output: '始终无效' }]);
  const result = executed(await invalid.run());
  assert.equal(result.exitCode, 1);
  assert.ok(result.error instanceof AgentCallError);
  assert.equal(result.error.operation, 'output');
  const call = listAgentCalls(invalid.database, result.runId)[0];
  assert.ok(call);
  assert.equal(listAgentTurns(invalid.database, call.id).length, 3);
  assert.equal(listAgentOutputs(invalid.database, call.id).length, 3);
  const gate = await environment(
    t,
    [{ output: successful }],
    `return p.call({...options, gates: [() => ({violations: ['必要报告不存在']})]});`,
    1,
  );
  const rejected = executed(await gate.run());
  assert.equal(rejected.exitCode, 1);
  assert.ok(rejected.error instanceof AgentCallError);
  assert.equal(rejected.error.operation, 'gate');
  assert.equal(gate.state().length, 2);
  assert.equal(
    listAgentCalls(gate.database, rejected.runId)[0]!.status,
    'fail',
  );
});

await test('单次角色调用最多 12 个 turn，不被较大的 gate 预算绕过', async (t) => {
  const env = await environment(
    t,
    [{ output: successful }],
    `return p.call({...options, gates: [() => ({violations: ['持续缺少证据']})]});`,
    20,
  );
  const result = executed(await env.run());
  assert.equal(result.exitCode, 1);
  assert.match(String(result.error), /12 个 turn/);
  assert.equal(env.state().length, 12);
  assert.equal(
    listAgentTurns(
      env.database,
      listAgentCalls(env.database, result.runId)[0]!.id,
    ).length,
    12,
  );
});

await test('宿主绑定规划文件和文档草稿目录，提示词传入相同绝对目标并保持输入只读', async (t) => {
  const plan = await environment(
    t,
    [{ output: successful }],
    `return p.call({...options, target: {kind: 'file', path: 'specs/new.md'}, readonlyPaths: ['specs/spec.md']});`,
    0,
    'planner',
  );
  const target = join(plan.main, 'specs/new.md');
  writeFileSync(
    plan.planPath,
    JSON.stringify([
      { output: successful, mutate: [{ path: target, text: '新规格' }] },
    ]),
  );
  const result = executed(await plan.run());
  assert.equal(result.exitCode, 0, String(result.error));
  assert.equal(readFileSync(target, 'utf8'), '新规格');
  assert.equal(
    readFileSync(join(plan.main, 'specs/spec.md'), 'utf8'),
    '保留已跟踪规格',
  );
  assert.match(
    listAgentTurns(
      plan.database,
      listAgentCalls(plan.database, result.runId)[0]!.id,
    )[0]!.prompt,
    /specs\/new\.md/,
  );
  const document = await environment(
    t,
    [{ output: successful }],
    `return p.call({...options, target: {kind: 'directory', path: 'drafts'}});`,
    0,
    'documenter',
  );
  const draft = join(
    document.directory,
    'data',
    encodeURIComponent(document.project.projectId),
    'runs',
    encodeURIComponent('角色运行'),
    'agents/call-1/reports/drafts/report.md',
  );
  writeFileSync(
    document.planPath,
    JSON.stringify([
      { output: successful, mutate: [{ path: draft, text: '本机草稿' }] },
    ]),
  );
  const done = executed(await document.run());
  assert.equal(done.exitCode, 0, String(done.error));
  assert.equal(readFileSync(draft, 'utf8'), '本机草稿');
  assert.match(
    listAgentTurns(
      document.database,
      listAgentCalls(document.database, done.runId)[0]!.id,
    )[0]!.prompt,
    /reports\/drafts/,
  );
});

function spawnChild(id: string, sender = '$parent') {
  return {
    method: 'item/completed',
    params: {
      threadId: sender,
      turnId: sender === '$parent' ? '$turn' : 'child-turn',
      item: {
        id: `spawn-${id}`,
        type: 'collabAgentToolCall',
        tool: 'spawnAgent',
        senderThreadId: sender,
        receiverThreadIds: [id],
        prompt: '调查一处实现',
        model: 'test-model',
        reasoningEffort: 'high',
        agentsStates: { [id]: { status: 'running', message: null } },
      },
    },
  };
}
function childUsage(id: string, tokens = 7, turnId = 'child-turn') {
  const usage = {
    inputTokens: tokens - 2,
    outputTokens: 2,
    totalTokens: tokens,
  };
  return {
    method: 'thread/tokenUsage/updated',
    params: { threadId: id, turnId, tokenUsage: { last: usage, total: usage } },
  };
}
function settleChild(id: string, status = 'completed', turnId = 'child-turn') {
  return {
    method: 'turn/completed',
    params: {
      threadId: id,
      turn: {
        id: turnId,
        status,
        error: status === 'failed' ? { message: '调查失败' } : null,
        items: [
          {
            id: 'child-answer',
            type: 'agentMessage',
            text: 'SOFA_RECON_OK 调查证据',
            phase: 'final_answer',
          },
        ],
      },
    },
  };
}
async function reconEnvironment(
  t: TestContext,
  steps: readonly unknown[],
  body = 'return p.call(options);',
) {
  return environment(t, steps, body, 0, 'scout', '', true);
}
function delegationOf(
  env: Awaited<ReturnType<typeof environment>>,
  runId: string,
) {
  const call = listAgentCalls(env.database, runId).at(-1);
  assert.ok(call);
  const turn = listAgentTurns(env.database, call.id).at(-1);
  assert.ok(turn);
  return { call, turn, delegation: field(turn.result, 'delegation') };
}

await test('原生调查委派：配置快照、并发边界、重复及交错事件、子结果和用量独立保留', async (t) => {
  const activity = {
    method: 'item/started',
    params: {
      threadId: '$parent',
      turnId: '$turn',
      item: {
        type: 'subAgentActivity',
        id: 'activity-a',
        kind: 'started',
        agentThreadId: 'a',
        agentPath: '/a',
      },
    },
  };
  const env = await reconEnvironment(t, [
    {
      output: successful,
      events: [
        childUsage('a'),
        spawnChild('a'),
        spawnChild('a'),
        activity,
        activity,
        {
          method: 'thread/started',
          params: {
            thread: {
              id: 'b',
              parentThreadId: '$parent',
              agentRole: 'sofa_recon',
              model: 'test-model',
              reasoningEffort: 'high',
            },
          },
        },
        childUsage('b', 11),
        settleChild('a'),
        settleChild('a'),
        {
          method: 'turn/started',
          params: {
            threadId: 'a',
            turn: { id: 'child-turn', status: 'inProgress' },
          },
        },
        settleChild('b', 'failed'),
        {
          method: 'turn/started',
          params: {
            threadId: 'a',
            turn: { id: 'child-second', status: 'inProgress' },
          },
        },
        childUsage('a', 9, 'child-second'),
        childUsage('a', 9, 'child-second'),
        settleChild('a', 'completed', 'child-second'),
        {
          method: 'item/completed',
          params: {
            threadId: '$parent',
            turnId: 'old-turn',
            item: { ...spawnChild('unrelated').params.item },
          },
        },
      ],
    },
  ]);
  await env.projects.withConfiguration(env.main, (config) =>
    config.set('project', 'agents.scout.subagents.max_concurrent', 2),
  );
  const result = executed(await env.run());
  assert.equal(result.exitCode, 0, String(result.error));
  const { call, turn, delegation } = delegationOf(env, result.runId);
  assert.equal(field(delegation, 'peakConcurrent'), 2);
  assert.deepEqual(field(delegation, 'violations'), []);
  assert.equal(field(delegation, 'usageAttribution'), 'separate');
  const children = field(delegation, 'children');
  assert.ok(Array.isArray(children));
  assert.equal(children.length, 2);
  assert.deepEqual(
    children.map((child) => field(child, 'status')),
    ['completed', 'failed'],
  );
  assert.deepEqual(
    children.map((child) => field(field(child, 'usage'), 'totalTokens')),
    [16, 11],
  );
  assert.equal(field(field(turn.result, 'attributedUsage'), 'totalTokens'), 20);
  assert.equal(field(delegation, 'cleanupRequired'), false);
  assert.equal(field(delegation, 'runtimeClosed'), true);
  const state = env.state()[0];
  assert.ok(state !== null && typeof state === 'object');
  const config = field(Reflect.get(state, 'threadConfig'), 'agents');
  assert.equal(field(config, 'enabled'), true);
  assert.equal(field(config, 'max_concurrent_threads_per_session'), 2);
  assert.equal(
    field(field(config, 'sofa_recon'), 'config_file'),
    join(call.directory, 'recon.toml'),
  );
  assert.equal(
    readFileSync(join(call.directory, 'recon.toml'), 'utf8'),
    reconConfiguration,
  );
  assert.match(
    readFileSync(join(call.directory, 'instructions.md'), 'utf8'),
    /只读调查/,
  );
  assert.equal(listAgentThreads(env.database, result.runId)[0]!.state, 'idle');
  assert.equal(result.closure?.childrenExited, true);
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('禁用委派角色收到真实协作事件时失败，阻止输出修正并保存阶段和进程事实', async (t) => {
  const env = await environment(t, [
    {
      output: '无效 JSON',
      events: [
        spawnChild('forbidden'),
        childUsage('forbidden'),
        settleChild('forbidden'),
      ],
    },
  ]);
  const result = executed(await env.run());
  assert.equal(result.exitCode, 1);
  const { call, turn, delegation } = delegationOf(env, result.runId);
  assert.equal(call.status, 'fail');
  assert.equal(field(turn.result, 'terminalStatus'), 'completed');
  assert.equal(field(turn.result, 'status'), 'failed');
  assert.equal(field(field(turn.result, 'error'), 'kind'), 'subagent_policy');
  assert.match(JSON.stringify(field(delegation, 'violations')), /禁用委派/);
  assert.equal(env.state().length, 1);
  assert.equal(listAgentOutputs(env.database, call.id).length, 0);
  assert.equal(listRunPhases(env.database, result.runId)[0]!.status, 'fail');
  assert.equal(
    listAgentThreads(env.database, result.runId)[0]!.state,
    'failed',
  );
  assert.equal(field(delegation, 'runtimeClosed'), true);
});

await test('调查委派超限与递归违规保留，即使后代全部完成也不能签发成功', async (t) => {
  const env = await reconEnvironment(t, [
    {
      output: successful,
      events: [
        spawnChild('a'),
        spawnChild('b'),
        spawnChild('grandchild', 'a'),
        {
          method: 'thread/started',
          params: {
            thread: {
              id: 'b',
              parentThreadId: '$parent',
              agentRole: 'builder',
            },
          },
        },
        settleChild('grandchild'),
        settleChild('a'),
        settleChild('b'),
      ],
    },
  ]);
  await env.projects.withConfiguration(env.main, (config) =>
    config.set('project', 'agents.scout.subagents.max_concurrent', 1),
  );
  const result = executed(await env.run());
  assert.equal(result.exitCode, 1);
  const { turn, delegation } = delegationOf(env, result.runId);
  assert.match(JSON.stringify(field(delegation, 'violations')), /超过上限/);
  assert.match(JSON.stringify(field(delegation, 'violations')), /递归/);
  assert.match(
    JSON.stringify(field(delegation, 'violations')),
    /未授权调查角色/,
  );
  assert.equal(field(turn.result, 'status'), 'failed');
  assert.equal(field(delegation, 'cleanupRequired'), false);
  assert.equal(field(delegation, 'usageAttribution'), 'unknown');
  assert.equal(
    listAgentThreads(env.database, result.runId)[0]!.state,
    'failed',
  );
});

await test('父 turn 先结束：晚到子终态保留，但不抹掉违规；活跃子代理关闭所属 runtime', async (t) => {
  const late = await reconEnvironment(t, [
    {
      output: successful,
      events: [spawnChild('late')],
      afterTerminal: [childUsage('late'), settleChild('late')],
    },
  ]);
  const failed = executed(await late.run());
  assert.equal(failed.exitCode, 1);
  const saved = delegationOf(late, failed.runId);
  assert.match(
    JSON.stringify(field(saved.delegation, 'violations')),
    /父 turn 结束时/,
  );
  assert.equal(field(saved.turn.result, 'terminalStatus'), 'completed');
  const live = await reconEnvironment(t, [
    {
      output: successful,
      events: [
        spawnChild('live'),
        {
          method: 'turn/started',
          params: {
            threadId: 'live',
            turn: { id: 'child-turn', status: 'inProgress' },
          },
        },
        settleChild('live'),
        {
          method: 'turn/started',
          params: {
            threadId: 'live',
            turn: { id: 'new-child-turn', status: 'inProgress' },
          },
        },
        settleChild('live'),
      ],
      keepAlive: true,
    },
  ]);
  const result = executed(
    await live.run('活跃后代', {
      args: ['--run-id', '活跃后代', '--cancel-grace-ms', '20'],
    }),
  );
  assert.equal(result.exitCode, 1);
  const { delegation } = delegationOf(live, result.runId);
  assert.equal(field(delegation, 'cleanupRequired'), true);
  assert.deepEqual(field(delegation, 'activeAtClose'), ['live']);
  assert.equal(field(delegation, 'runtimeClosed'), true);
  const children = field(delegation, 'children');
  assert.ok(Array.isArray(children));
  assert.equal(field(children[0], 'status'), 'running');
  assert.equal(result.closure?.childrenExited, true);
  assert.deepEqual(listResourceOccupancies(live.database), []);
});

await test('调查角色配置预检和文件摘要续接：无效声明不启动，修改后拒绝复用原 thread', async (t) => {
  const invalid = await reconEnvironment(t, [{ output: successful }]);
  writeFileSync(
    invalid.rolePath,
    reconConfiguration.replace(
      'sandbox_mode = "read-only"',
      'sandbox_mode = "workspace-write"',
    ),
  );
  const refused = executed(await invalid.run());
  assert.equal(refused.exitCode, 1);
  assert.match(String(rootCause(refused.error)), /只读/);
  assert.equal(invalid.state().length, 0);
  assert.equal(listAgentCalls(invalid.database, refused.runId).length, 0);
  const env = await reconEnvironment(t, [
    {
      output: successful,
      events: [spawnChild('a'), childUsage('a'), settleChild('a')],
    },
  ]);
  const first = executed(await env.run());
  assert.equal(first.exitCode, 0, String(first.error));
  const second = executed(await env.run('角色运行', { mode: 'reuse' }));
  assert.equal(second.exitCode, 0, String(second.error));
  assert.equal(env.state().length, 2);
  const calls = listAgentCalls(env.database, first.runId);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0]!.hostProcessId, calls[1]!.hostProcessId);
  writeFileSync(env.rolePath, reconConfiguration + '\n# 配置变更\n');
  const changed = executed(await env.run('角色运行', { mode: 'reuse' }));
  assert.equal(changed.exitCode, 1);
  assert.match(String(rootCause(changed.error)), /不兼容/);
  assert.equal(env.state().length, 2);
});

await test('调查流异常与超时均关闭活跃后代，保留父输出、子用量及原始失败', async (t) => {
  const broken = await reconEnvironment(t, [
    {
      output: successful,
      events: [spawnChild('broken'), childUsage('broken')],
      status: 'broken',
      keepAlive: true,
    },
  ]);
  const failed = executed(
    await broken.run('流异常', {
      args: ['--run-id', '流异常', '--cancel-grace-ms', '20'],
    }),
  );
  assert.equal(failed.exitCode, 1);
  const original = delegationOf(broken, failed.runId);
  assert.equal(field(field(original.turn.result, 'error'), 'kind'), 'protocol');
  assert.equal(field(original.turn.result, 'status'), 'failed');
  const text = field(original.turn.result, 'text');
  assert.ok(typeof text === 'string');
  assert.match(text, /完成调查/);
  assert.equal(field(original.delegation, 'cleanupRequired'), true);
  assert.equal(field(original.delegation, 'runtimeClosed'), true);
  assert.equal(field(original.delegation, 'usageAttribution'), 'separate');
  const timeout = await reconEnvironment(t, [
    {
      output: successful,
      events: [spawnChild('timeout')],
      status: 'hang',
      keepAlive: true,
    },
  ]);
  await timeout.projects.withConfiguration(timeout.main, (config) =>
    config.set('project', 'codex.turn_timeout_s', 1),
  );
  const interrupted = executed(
    await timeout.run('超时', {
      args: ['--run-id', '超时', '--cancel-grace-ms', '20'],
    }),
  );
  const saved = delegationOf(timeout, interrupted.runId);
  assert.equal(field(saved.turn.result, 'status'), 'interrupted');
  assert.equal(field(field(saved.turn.result, 'error'), 'kind'), 'timeout');
  assert.equal(
    field(field(saved.turn.result, 'interruption'), 'response'),
    'acknowledged',
  );
  assert.equal(field(saved.delegation, 'cleanupRequired'), true);
  assert.equal(field(saved.delegation, 'runtimeClosed'), true);
  assert.equal(interrupted.closure?.childrenExited, true);
  assert.deepEqual(listResourceOccupancies(timeout.database), []);
});

await test('取消与二次升级关闭调查 runtime，子协议终态未知时仍保留独立 OS 退出证明', async (t) => {
  const env = await reconEnvironment(t, [
    {
      output: successful,
      events: [spawnChild('cancelled'), childUsage('cancelled')],
      status: 'hang',
      keepAlive: true,
    },
  ]);
  const controller = new AbortController(),
    force = new AbortController();
  const task = env.run('委派取消', {
    signal: controller.signal,
    forceSignal: force.signal,
  });
  const deadline = Date.now() + 5000;
  while (!env.ready()) {
    assert.ok(Date.now() < deadline, '等待可控子代理创建通知');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  controller.abort(new Error('用户取消调查'));
  force.abort(new Error('用户二次升级'));
  const result = executed(await task);
  assert.equal(result.outcome.status, 'cancelled');
  const { call, turn, delegation } = delegationOf(env, result.runId);
  assert.equal(call.status, 'cancelled');
  assert.equal(field(turn.result, 'status'), 'interrupted');
  assert.equal(field(delegation, 'cleanupRequired'), true);
  assert.equal(field(delegation, 'runtimeClosed'), true);
  const children = field(delegation, 'children');
  assert.ok(Array.isArray(children));
  assert.equal(field(children[0], 'status'), 'running');
  assert.equal(field(field(children[0], 'usage'), 'totalTokens'), 7);
  assert.equal(
    listAgentThreads(env.database, result.runId)[0]!.state,
    'failed',
  );
  assert.equal(result.closure?.childrenExited, true);
  assert.deepEqual(listResourceOccupancies(env.database), []);
});
