import assert from 'node:assert/strict';
import {
  existsSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  mkdirSync,
  cpSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { git, repository } from './project-support.js';
import { roleEnvironment, roleStep } from './roles-cli-support.js';

await test('4.5 只读声明不能调用 builder；允许调查委派的父子用量分别查询', (t) => {
  const env = roleEnvironment(t);
  writeFileSync(
    join(env.main, '.sofa/workflows/readonly.ts'),
    `import run from './prompt.js'; export { options } from './prompt.js'; export const workspaceAccess = () => 'read'; export default run;`,
  );
  env.plan([roleStep('builder')]);
  const forbidden = env.run('只读实施', ['请求'], 'project:readonly');
  assert.equal(forbidden.status, 1, forbidden.stderr);
  assert.match(forbidden.stderr, /只读工作流只能调用/);
  assert.equal(env.state().length, 0);
  const rolePath = join(env.main, '.codex/agents');
  mkdirSync(rolePath, { recursive: true });
  cpSync(
    fileURLToPath(
      new URL('../workflows/codex-agents/sofa_recon.toml', import.meta.url),
    ),
    join(rolePath, 'sofa_recon.toml'),
  );
  env.ok(
    ['config', 'set', '--project', 'agents.scout.subagents.enabled', 'true'],
    env.main,
  );
  env.plan([
    roleStep('scout', {
      events: [
        {
          method: 'item/completed',
          params: {
            threadId: '$parent',
            turnId: '$turn',
            item: {
              id: 'spawn',
              type: 'collabAgentToolCall',
              tool: 'spawnAgent',
              senderThreadId: '$parent',
              receiverThreadIds: ['child'],
              agentsStates: { child: { status: 'running', message: null } },
            },
          },
        },
        {
          method: 'thread/tokenUsage/updated',
          params: {
            threadId: 'child',
            turnId: 'child-turn',
            tokenUsage: {
              last: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
            },
          },
        },
        {
          method: 'turn/completed',
          params: {
            threadId: 'child',
            turn: {
              id: 'child-turn',
              status: 'completed',
              error: null,
              items: [
                {
                  id: 'answer',
                  type: 'agentMessage',
                  text: 'SOFA_RECON_OK 实际调查证据',
                  phase: 'final_answer',
                },
              ],
            },
          },
        },
      ],
    }),
  ]);
  const allowed = env.run('允许委派', ['调查请求'], 'global:scout');
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(allowed.stdout, /父用量：20 tokens.*子用量：7 tokens/);
  const details = env.details('允许委派');
  assert.equal(details.agentUsage.childTokens, 7);
  assert.equal(details.agentUsage.unknownChildThreads, 0);
  assert.match(env.ok(['runs', 'show', '允许委派']), /实际调查证据/);
});

await test('4.5 结构修正在同 thread 完成；未知用量不记为零或累计历史总量', (t) => {
  const env = roleEnvironment(t);
  env.plan([
    roleStep('scout', { output: 'invalid JSON' }),
    roleStep('scout', { noLast: true }),
  ]);
  const result = env.run('结构修正', ['请求'], 'global:scout');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /模型调用：1；turn：2；父用量：40 tokens/);
  const turns = env.details('结构修正').agentCalls[0]?.turns;
  assert.deepEqual(
    turns?.map((turn) => turn.purpose),
    ['initial', 'structure'],
  );
  assert.match(JSON.stringify(turns), /cumulative-delta/);
  env.plan([roleStep('scout', { noLast: true })]);
  const unknown = env.run('未知用量', ['请求'], 'global:scout');
  assert.equal(unknown.status, 0, unknown.stderr);
  assert.match(unknown.stdout, /未知 turn：1/);
  assert.equal(env.details('未知用量').agentUsage.unknownParentTurns, 1);
});

await test('4.5 完成与取消相遇保存实际 completed 协议终态，停止后续成功流程', async (t) => {
  const env = roleEnvironment(t);
  env.plan([roleStep('scout', { status: 'hang', interruptMode: 'complete' })]);
  const running = env.start('完成相遇', ['请求'], 'global:scout');
  try {
    await env.ready(running);
    assert.ok(running.child.kill('SIGINT'));
    const result = await env.bounded(running);
    assert.equal(result.status, 130, result.stderr);
    const details = env.details('完成相遇');
    assert.equal(details.run.status, 'cancelled');
    assert.match(
      JSON.stringify(details.agentCalls[0]?.turns[0]?.result),
      /"terminalStatus":"completed"/,
    );
    assert.equal(env.state().length, 1);
    assert.deepEqual(env.occupancies(), []);
  } finally {
    if (running.child.exitCode === null) running.child.kill('SIGINT');
    await env.bounded(running);
  }
});

await test('4.5 角色实际身份变化导致退出未知时保留占用和已知事实，不冒险发送信号', async (t) => {
  const env = roleEnvironment(t);
  const identityGate = join(env.directory, 'change-identity');
  env.plan([
    roleStep('scout', {
      status: 'hang',
      keepAlive: true,
      interruptMode: 'ignore',
      identityGate,
    }),
  ]);
  const running = env.start(
    '退出未知角色',
    ['请求', '--cancel-grace-ms', '0'],
    'global:scout',
  );
  let pid = 0;
  try {
    await env.ready(running);
    const process = env
      .details('退出未知角色')
      .processes.find((record) => record.kind === 'codex-app-server');
    assert.ok(process?.startMarker);
    pid = process.pid;
    writeFileSync(identityGate, 'change');
    await env.waitFor(() => existsSync(identityGate + '.changed'), running);
    assert.ok(running.child.kill('SIGINT'));
    const result = await env.bounded(running);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /最终结果未提交/);
    assert.match(result.stderr, /收尾错误/);
    const details = env.details('退出未知角色');
    assert.equal(details.run.status, 'running');
    assert.equal(details.events.length, 1);
    assert.equal(env.occupancies().length, 2);
    assert.match(JSON.stringify(details.agentCalls), /unknown/);
    assert.equal(env.run('未知占用冲突', ['请求'], 'global:prompt').status, 2);
    // 测试拥有实际创建的进程；由测试回收故意改变身份的现场，宿主不释放未知占用。
  } finally {
    if (pid) process.kill(-pid, 'SIGKILL');
    if (running.child.exitCode === null) running.child.kill('SIGINT');
    await env.bounded(running);
  }
});

for (const source of ['global', 'project'])
  await test(`4.5 ${source} scout/prompt 经独立 CLI 成功和失败；报告留在本机且不提交`, (t) => {
    const env = roleEnvironment(t);
    const head = git(env.main, 'rev-parse', 'HEAD');
    // 独立角色入口不依赖 quality 配置准入。
    env.ok(
      ['config', 'unset', '--project', 'quality.checks.test.argv'],
      env.main,
    );
    for (const entry of ['scout', 'prompt']) {
      const role = entry === 'scout' ? 'scout' : 'builder';
      env.plan([
        roleStep(
          role,
          role === 'builder'
            ? { mutate: [{ path: '$workspace/实施.txt', text: '实际实施' }] }
            : {},
        ),
      ]);
      const result = env.run(entry, ['直接请求'], `${source}:${entry}`);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /模型调用：1；turn：1；父用量：20 tokens/);
      const details = env.details(entry),
        call = details.agentCalls[0]?.call;
      assert.equal(details.run.status, 'success');
      assert.equal(
        details.contexts[0]?.snapshot.workspaceAccess,
        entry === 'scout' ? 'read' : 'write',
      );
      assert.equal(details.checks.length, 0);
      assert.equal(call?.role, role);
      assert.ok(
        call?.directory.startsWith(join(env.directory, '.sofa/projects')),
      );
      assert.ok(existsSync(join(call.directory, 'reports', role + '.md')));
      assert.equal(details.agentUsage.parentTokens, 20);
      assert.equal(details.agentThreads[0]?.state, 'idle');
      const show = env.ok(['runs', 'show', entry]);
      assert.match(show, /角色调用 #.*thread 映射/s);
      assert.match(show, /fixture\/ready/);
      assert.match(show, /实际协议终态="completed"/);
      assert.match(env.ok(['runs', 'logs', entry]), /真实角色诊断/);
      assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
      assert.equal(git(env.main, 'diff', '--cached'), '');
      assert.equal(existsSync(join(env.main, 'reports')), false);
      assert.deepEqual(env.occupancies(), []);
      const failed = roleStep(role);
      env.plan([
        {
          ...failed,
          output: { ...failed.output, status: 'fail', summary: '明确角色阻塞' },
        },
      ]);
      const failure = env.run(
        entry + '-失败',
        ['失败请求'],
        `${source}:${entry}`,
      );
      assert.equal(failure.status, 1, failure.stderr);
      assert.equal(
        env.details(entry + '-失败').agentCalls[0]?.call.status,
        'fail',
      );
      assert.match(env.ok(['runs', 'show', entry + '-失败']), /明确角色阻塞/);
      assert.deepEqual(env.occupancies(), []);
    }
    assert.equal(env.state().length, 1);
    assert.equal(readFileSync(join(env.main, '实施.txt'), 'utf8'), '实际实施');
  });

await test('4.5 启动目录文件请求跨工作树定位；无发现及 reviewer 否决可成功，角色限制准入前固定', (t) => {
  const env = roleEnvironment(t);
  const linked = join(env.directory, 'linked');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  writeFileSync(join(env.directory, 'request.md'), '来自启动目录的调查请求');
  env.plan([roleStep('scout')]);
  assert.equal(
    env.run(
      '文件调查',
      ['request.md', '--cwd', linked],
      'global:scout',
      env.directory,
    ).status,
    0,
  );
  assert.match(JSON.stringify(env.state()), /来自启动目录的调查请求/);
  assert.equal(env.details('文件调查').run.workspacePath, linked);
  env.plan([roleStep('reviewer')]);
  const review = env.run(
    '否决',
    ['评审请求', '--agent', 'reviewer'],
    'project:prompt',
  );
  assert.equal(review.status, 0, review.stderr);
  assert.match(env.ok(['runs', 'show', '否决']), /"approved": false/);
  const before = env.records();
  for (const role of ['planner', 'documenter', 'unknown']) {
    const result = env.run(
      '禁止-' + role,
      ['请求', '--agent', role],
      'global:prompt',
    );
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /只能选择/);
  }
  assert.deepEqual(env.records(), before);
  assert.equal(env.state().length, 1);
  assert.match(env.ok(['run', 'global:prompt', '--help']), /--agent/);
  writeFileSync(join(env.main, 'empty.md'), ' \n');
  assert.equal(env.run('空文件', ['empty.md'], 'global:scout').status, 2);
  assert.deepEqual(env.details('空文件').phases, []);
  assert.equal(env.state().length, 1);
});

await test('4.5 decomposer 原参数绑定执行树规格，限制任务目录并核对 ready 和实际工件', (t) => {
  const env = roleEnvironment(t);
  writeFileSync(
    join(env.directory, 'specs.md'),
    '不能作为请求读取的启动目录文本',
  );
  const step = roleStep('decomposer');
  env.plan([
    {
      ...step,
      output: {
        ...step.output,
        artifacts: [
          { path: '$report' },
          { path: 'specs/spec.tickets/ticket-set.md' },
        ],
      },
      mutate: [
        {
          path: '$workspace/specs/spec.tickets/ticket-set.md',
          text: '实际任务集合',
        },
      ],
    },
  ]);
  const result = env.run(
    '分解',
    ['specs/spec.md', '--agent', 'decomposer', '--cwd', env.main],
    'global:prompt',
    env.directory,
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.stringify(env.state()), /specs\/spec.md/);
  assert.doesNotMatch(JSON.stringify(env.state()), /保留已跟踪规格/);
  assert.equal(env.details('分解').agentCalls[0]?.call.role, 'decomposer');
  assert.equal(
    readFileSync(join(env.main, 'specs/spec.md'), 'utf8'),
    '保留已跟踪规格',
  );
  assert.equal(
    existsSync(join(env.main, 'specs/spec.tickets/index.json')),
    false,
  );
  const failed = {
    ...step,
    output: {
      ...step.output,
      status: 'fail',
      outcome: 'needs_decision',
      summary: '需要产品决策',
      ticketSetPath: '',
    },
  };
  env.plan([failed]);
  assert.equal(
    env.run(
      '分解决策',
      ['specs/spec.md', '--agent', 'decomposer'],
      'project:prompt',
    ).status,
    1,
  );
  assert.match(env.ok(['runs', 'show', '分解决策']), /needs_decision/);
  symlinkSync(
    join(env.main, 'specs/spec.md'),
    join(env.main, 'specs/alias.md'),
  );
  assert.equal(
    env.run(
      '规格别名',
      ['specs/alias.md', '--agent', 'decomposer'],
      'global:prompt',
    ).status,
    2,
  );
  assert.equal(env.state().length, 1);
});

await test('4.5 实际报告缺失、只读越界及禁止委派停止正常流程并保留失败证据', (t) => {
  const env = roleEnvironment(t);
  const head = git(env.main, 'rev-parse', 'HEAD');
  const cases = [
    {
      id: '缺报告',
      step: roleStep('scout', { report: false }),
      pattern: /工件不存在/,
    },
    {
      id: '越界',
      step: roleStep('scout', {
        mutate: [{ path: '$workspace/specs/spec.md', text: '禁止覆盖' }],
      }),
      pattern: /写入保护|越界/,
    },
    {
      id: '非法委派',
      step: roleStep('scout', {
        events: [
          {
            method: 'item/completed',
            params: {
              threadId: '$parent',
              turnId: '$turn',
              item: {
                id: 'spawn',
                type: 'collabAgentToolCall',
                tool: 'spawnAgent',
                status: 'completed',
                senderThreadId: '$parent',
                receiverThreadIds: ['child'],
                agentsStates: {
                  child: { status: 'completed', message: '子结果' },
                },
              },
            },
          },
        ],
      }),
      pattern: /禁用委派/,
    },
  ];
  for (const { id, step, pattern } of cases) {
    env.plan([step]);
    const result = env.run(id, ['调查请求'], 'global:scout');
    assert.equal(result.status, 1, result.stderr);
    assert.match(env.ok(['runs', 'show', id]), pattern);
    assert.deepEqual(
      env.details(id).phases.map((phase) => phase.status),
      ['success', 'fail'],
    );
    assert.equal(env.state().length, 1);
    assert.deepEqual(env.occupancies(), []);
  }
  assert.equal(
    readFileSync(join(env.main, 'specs/spec.md'), 'utf8'),
    '保留已跟踪规格',
  );
  assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
});

await test('4.5 同 ID 顺序续接保留历史及累计用量，本次摘要隔离；项目和工作树归属不变', (t) => {
  const env = roleEnvironment(t);
  env.plan([roleStep('scout'), roleStep('scout')]);
  assert.equal(env.run('续接', ['第一次'], 'global:scout').status, 0);
  const first = env.details('续接');
  const second = env.run('续接', ['第二次'], 'project:scout');
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /模型调用：1；turn：1；父用量：20 tokens/);
  const details = env.details('续接');
  assert.equal(details.agentCalls.length, 2);
  assert.equal(details.agentUsage.parentTokens, 40);
  assert.deepEqual(details.phases.slice(0, 2), first.phases);
  assert.match(JSON.stringify(env.state()), /"resumed":true/);
  const other = join(env.directory, 'other');
  repository(other);
  env.ok(['project', 'init'], other);
  assert.equal(env.run('续接', ['另一项目'], 'global:scout', other).status, 2);
  const linked = join(env.directory, 'linked');
  git(env.main, 'worktree', 'add', '-b', 'another-tree', linked);
  assert.equal(env.run('续接', ['另一树'], 'global:scout', linked).status, 2);
  assert.equal(env.state().length, 2);
  const logsBefore = env.details('续接').agentCalls;
  const path = details.agentCalls[0]?.turns[0]?.outputPath;
  assert.ok(path);
  rmSync(path);
  assert.equal(env.cli(['runs', 'logs', '续接']).status, 1);
  assert.deepEqual(env.details('续接').agentCalls, logsBefore);
});

for (const twice of [false, true])
  await test(`4.5 运行中查询与同 ID 互斥，角色取消${twice ? '第二次立即' : '宽限届满'}升级并收尾`, async (t) => {
    const env = roleEnvironment(t);
    const termPath = join(env.directory, 'term');
    env.plan([
      roleStep('scout', {
        status: 'hang',
        keepAlive: true,
        interruptMode: 'ignore',
        termPath,
      }),
    ]);
    const running = env.start(
      '取消角色',
      ['请求', '--cancel-grace-ms', twice ? '60000' : '200'],
      'global:scout',
    );
    try {
      await env.ready(running);
      const occupied = env.occupancies();
      assert.match(
        env.ok(['runs', 'show', '取消角色']),
        /角色调用 #.*：running/,
      );
      assert.match(env.ok(['runs', 'logs', '取消角色']), /fixture\/ready/);
      assert.equal(env.run('取消角色', ['并发'], 'project:scout').status, 2);
      assert.deepEqual(env.occupancies(), occupied);
      assert.ok(running.child.kill('SIGINT'));
      await env.waitFor(() => existsSync(termPath), running);
      if (twice) assert.ok(running.child.kill('SIGINT'));
      const result = await env.bounded(running);
      assert.equal(result.status, 130, result.stderr);
      if (twice) assert.match(result.stderr, /立即升级终止/);
      const details = env.details('取消角色');
      assert.equal(details.run.status, 'cancelled');
      assert.equal(details.agentCalls[0]?.call.status, 'cancelled');
      assert.equal(details.agentThreads[0]?.state, 'failed');
      assert.ok(
        details.processes
          .filter((record) => record.kind !== 'host')
          .every((record) => record.endedAt !== null),
      );
      assert.deepEqual(env.occupancies(), []);
      assert.match(env.ok(['runs', 'logs', '取消角色']), /真实角色诊断/);
    } finally {
      if (running.child.exitCode === null) running.child.kill('SIGINT');
      await env.bounded(running);
    }
  });

await test('4.5 角色成功但结束 COMMIT 失败保留调用、历史和占用，分别呈现收尾错误', async (t) => {
  const env = roleEnvironment(t);
  env.plan([roleStep('scout')]);
  const fixture = fileURLToPath(
    new URL('./fixtures/cli-commit-failure.ts', import.meta.url),
  );
  const running = env.start('结束故障', ['请求'], 'global:scout', fixture);
  const result = await env.bounded(running);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /最终结果未提交/);
  assert.match(result.stderr, /收尾错误/);
  const details = env.details('结束故障');
  assert.equal(details.run.status, 'running');
  assert.equal(details.agentCalls[0]?.call.status, 'success');
  assert.equal(details.events.length, 1);
  assert.equal(env.occupancies().length, 2);
  assert.match(env.ok(['runs', 'logs', '结束故障']), /真实角色诊断/);
});

await test('4.5 turn 事实保存失败不宣告成功，保留实际输出及独立失败事实', async (t) => {
  const env = roleEnvironment(t);
  env.plan([roleStep('scout', { status: 'hang' })]);
  const running = env.start('事实故障', ['请求'], 'global:scout');
  try {
    await env.ready(running);
    const db = env.database();
    let result;
    try {
      db.db.run(
        sql.raw(
          "CREATE TRIGGER reject_agent_end BEFORE UPDATE ON agent_turns WHEN NEW.ended_at IS NOT NULL BEGIN SELECT RAISE(FAIL, 'turn 事实写入故障'); END",
        ),
      );
      assert.ok(running.child.kill('SIGINT'));
      result = await env.bounded(running);
    } finally {
      db.db.run(sql.raw('DROP TRIGGER IF EXISTS reject_agent_end'));
      db.close();
    }
    assert.equal(result.status, 1, result.stderr);
    const details = env.details('事实故障');
    assert.equal(details.agentCalls[0]?.call.status, 'evidence-failed');
    assert.equal(details.agentCalls[0]?.call.evidenceComplete, false);
    assert.match(env.ok(['runs', 'show', '事实故障']), /turn 事实写入故障/);
    assert.match(env.ok(['runs', 'logs', '事实故障']), /角色执行完成/);
    assert.deepEqual(env.occupancies(), []);
  } finally {
    if (running.child.exitCode === null) running.child.kill('SIGINT');
    await env.bounded(running);
  }
});
