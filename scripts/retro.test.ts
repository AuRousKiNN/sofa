import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  array,
  backgroundControl,
  builder,
  cli,
  config,
  object,
  retroReport,
  review,
  setup,
  waitForRetroArtifact,
} from './fixtures/harness.ts';
import {
  completionFileName,
  legacyCompletionFileName,
  reportFileName,
  stateFileName,
  temporarySuffix,
} from '../src/modules/history/artifacts.ts';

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
  await waitForRetroArtifact(f, runId, 'reported');
  const result = f.run('show', runId, '--retro', '--json');
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.data.status, 'reported', JSON.stringify(result.data));
  assert.deepEqual(object(result.data.report).result, {
    role: 'retro',
    ...report,
  });
  const evidence = object(object(result.data.report).evidence);
  assert.equal(evidence.coverage, 'complete');
  assert.deepEqual(evidence.references, [
    { threadId: 'source', turnId: 'source-turn', itemId: 'source-item' },
  ]);
  assert.deepEqual(evidence.gaps, []);
  assert.equal(object(f.run('show', runId).data.retro).status, 'reported');
  const trace = readFileSync(f.trace, 'utf8');
  assert.match(trace, /source-item/);
  assert.match(trace, new RegExp(runId));
  assert.match(trace, /sofa-readonly/);
  const input = trace
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .find((value) => value.role === 'retro' && Array.isArray(value.input));
  assert.ok(input);
  assert.match(JSON.stringify(input.input), /source-item/);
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
  await waitForRetroArtifact(f, runId, 'reported');
  const shown = f.run('show', runId, '--retro');
  assert.equal(shown.code, 0, shown.stderr);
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
  writeFileSync(
    join(directory, `.${reportFileName}.incomplete${temporarySuffix}`),
    '{',
  );
  assert.equal(f.run('show', runId, '--retro', '--json').data.status, 'none');
  const statePath = join(directory, stateFileName);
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
  const reportPath = join(directory, reportFileName);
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
  await waitForRetroArtifact(f, runId, 'failed');
  const shown = f.run('show', runId, '--retro');
  assert.equal(shown.code, 0, shown.stderr);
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
    completionFileName(executionId),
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
              completionFileName(
                String(object(array(after.executions).at(-1)).id),
              ),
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
      const requested = f.run('retro', runId);
      assert.equal(requested.code, 0, requested.stderr);
      await waitForRetroArtifact(f, runId, 'reported');
      const shown = f.run('show', runId, '--retro', '--json');
      assert.equal(shown.code, 0, shown.stderr);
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
  const path = join(root, completionFileName(executionId));
  const completion = readFileSync(path, 'utf8');
  const legacy = join(root, legacyCompletionFileName);
  writeFileSync(legacy, '{损坏的旧版共享记录');
  assert.equal(f.run('resume', runId).code, 2);
  rmSync(path);
  const corrupted = f.run('retro', runId);
  assert.equal(corrupted.code, 1);
  assert.match(corrupted.stderr, /无法读取运行收尾工件.*host-completed\.json/);
  writeFileSync(legacy, completion);
  assert.equal(f.run('resume', runId).code, 2);
  const requested = f.run('retro', runId);
  assert.equal(requested.code, 0, requested.stderr);
  await waitForRetroArtifact(f, runId, 'reported');
  const shown = f.run('show', runId, '--retro', '--json');
  assert.equal(shown.code, 0, shown.stderr);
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
  const requested = f.run('retro', runId);
  assert.equal(requested.code, 0, requested.stderr);
  await waitForRetroArtifact(f, runId, 'reported');
  const shown = f.run('show', runId, '--retro', '--json');
  assert.equal(shown.code, 0, shown.stderr);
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
  const retro = f.run('retro', runId);
  assert.equal(retro.code, 0, retro.stderr);
  await waitForRetroArtifact(f, runId, 'reported');
  const shown = f.run('show', runId, '--retro', '--json');
  assert.equal(shown.code, 0, shown.stderr);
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
  await waitForRetroArtifact(f, runId, 'reported');
  const shown = f.run('show', runId, '--retro', '--json');
  assert.equal(shown.code, 0, shown.stderr);
  assert.equal(shown.data.status, 'reported', JSON.stringify(shown.data));
  const evidence = object(object(shown.data.report).evidence);
  assert.deepEqual(
    array(evidence.threads).map((value) => object(value).threadId),
    ['before-resume', 'after-resume'],
  );
});
