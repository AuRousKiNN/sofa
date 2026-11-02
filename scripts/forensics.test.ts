import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { callAgent } from '../dist/modules/agents/index.js';
import type { AgentCommand } from '../dist/modules/agents/index.js';
import type { CommandResult } from '../dist/modules/commands/index.js';
import type { AgentSettings } from '../dist/modules/settings/index.js';

const fixturePath = resolve('scripts/fixtures/codex.ts');

interface FixtureStep {
  role: 'retro';
  threadId?: string;
  output?: unknown;
  replies?: unknown[];
  evidencePages?: Record<
    string,
    Record<string, { result?: unknown; error?: unknown }>
  >;
  evidenceChildren?: Record<
    string,
    Record<string, { result?: unknown; error?: unknown }>
  >;
}

function object(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return Object.fromEntries(Object.entries(value));
}
function array(value: unknown): unknown[] {
  assert.ok(Array.isArray(value));
  return value;
}
function text(value: unknown): string {
  assert.equal(typeof value, 'string');
  return String(value);
}
function turn(id: string, items: unknown[]) {
  return { id, items };
}
function message(id: string, body: string) {
  return { id, type: 'agentMessage', text: body };
}
function collab(
  id: string,
  tool: string,
  status: string,
  senderThreadId: string,
  receiver: string,
) {
  return {
    id,
    type: 'collabAgentToolCall',
    tool,
    status,
    senderThreadId,
    receiverThreadIds: [receiver],
    agentsStates: { [receiver]: { status } },
  };
}
function pages(f: ReturnType<typeof fixture>): Record<string, unknown>[] {
  return readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => object(JSON.parse(line) as unknown));
}
function prompts(f: ReturnType<typeof fixture>): string[] {
  return pages(f)
    .filter((entry) => entry.role === 'retro' && Array.isArray(entry.input))
    .map((entry) => text(object(array(entry.input)[0]).text));
}

/** 把夹具 app-server 子进程桥接到 callAgent 需要的命令交互。 */
function command(state: {
  directory: string;
  scenario: string;
  trace: string;
  children: Set<ChildProcess>;
}): AgentCommand {
  let serial = 0;
  return (input, interaction) =>
    new Promise((resolveResult) => {
      const stdout = join(state.directory, `stdout-${++serial}.log`);
      const stderr = join(state.directory, `stderr-${serial}.log`);
      const out = openSync(stdout, 'wx', 0o600);
      const err = openSync(stderr, 'wx', 0o600);
      const result: CommandResult = {
        status: 'failed',
        pid: null,
        exitCode: null,
        signal: null,
        error: null,
        cleanupErrors: [],
        outputComplete: false,
        exitObserved: false,
      };
      let settled = false;
      const child = spawn(input.command, [...input.args], {
        cwd: input.cwd,
        env: {
          ...process.env,
          SOFA_FIXTURE: state.scenario,
          SOFA_TRACE: state.trace,
        },
        stdio: [interaction ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
      state.children.add(child);
      result.pid = child.pid ?? null;
      function finish() {
        if (settled) return;
        settled = true;
        for (const fd of [out, err]) {
          try {
            closeSync(fd);
          } catch (cause) {
            result.cleanupErrors.push(String(cause));
          }
        }
        state.children.delete(child);
        child.unref();
        try {
          interaction?.closed(result);
        } catch (cause) {
          result.cleanupErrors.push(`协议收尾回调失败：${String(cause)}`);
        }
        resolveResult({ result, stdout });
      }
      child.once('error', (cause) => {
        result.error = String(cause);
        result.status = 'failed';
        finish();
      });
      child.once('exit', (code, signal) => {
        result.exitObserved = true;
        result.exitCode = code;
        result.signal = signal;
        if (!result.error) {
          result.status = signal ? 'failed' : 'exited';
          if (signal) result.error = `命令被信号 ${signal} 终止`;
        }
      });
      child.once('close', () => {
        result.outputComplete = true;
        finish();
      });
      function write(fd: number, data: Buffer) {
        try {
          writeSync(fd, data);
        } catch (cause) {
          result.error ??= `写入命令日志失败：${String(cause)}`;
          result.status = 'failed';
          child.kill('SIGKILL');
        }
      }
      child.stdout?.on('data', (data: Buffer) => {
        write(out, data);
        if (!settled) {
          try {
            interaction?.output(data);
          } catch (cause) {
            result.error ??= String(cause);
            result.status = 'failed';
            child.kill('SIGKILL');
          }
        }
      });
      child.stderr?.on('data', (data: Buffer) => write(err, data));
      // 子进程提前退出时，协议写入可能得到 EPIPE；结束状态由 close 统一报告。
      child.stdin?.on('error', () => {});
      try {
        interaction?.start(
          (value) => {
            child.stdin?.write(value);
          },
          () => {
            child.stdin?.end();
          },
        );
      } catch (cause) {
        result.error = String(cause);
        result.status = 'failed';
        child.kill('SIGKILL');
      }
    });
}

function fixture(t: TestContext, steps: FixtureStep[]) {
  const root = mkdtempSync(join(tmpdir(), 'sofa-forensics-'));
  const checkout = join(root, 'checkout');
  const directory = join(root, 'agent');
  const bin = join(root, 'bin');
  for (const path of [checkout, directory, bin]) mkdirSync(path);
  const scenario = join(root, 'scenario.json');
  const trace = join(root, 'trace.jsonl');
  writeFileSync(scenario, JSON.stringify(steps));
  writeFileSync(trace, '');
  writeFileSync(join(checkout, 'README.md'), '测试工作区\n');
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  writeFileSync(
    join(bin, 'codex'),
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixturePath)} "$@"\n`,
    { mode: 0o755 },
  );
  const children = new Set<ChildProcess>();
  const execute = command({ directory, scenario, trace, children });
  t.after(() => {
    for (const child of children)
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGKILL');
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    checkout,
    directory,
    scenario,
    trace,
    bin,
    execute,
    children,
  };
}

async function investigate(
  t: TestContext,
  options: {
    steps: FixtureStep[];
    evidenceThreads: string[];
    excludedEvidenceThreads?: string[];
    settings?: AgentSettings;
  },
) {
  const f = fixture(t, options.steps);
  const previous = process.env.PATH;
  assert.ok(previous);
  process.env.PATH = `${f.bin}${delimiter}${previous}`;
  try {
    const record = await callAgent({
      checkout: f.checkout,
      role: 'retro',
      request: '复盘原运行 runId：run-1，checkout：测试工作区。',
      evidenceThreads: options.evidenceThreads,
      ...(options.excludedEvidenceThreads
        ? { excludedEvidenceThreads: options.excludedEvidenceThreads }
        : {}),
      settings: options.settings ?? {},
      protectedPaths: [],
      directory: f.directory,
      execute: f.execute,
      record: () => {},
      activity: () => {},
    });
    return { ...f, record };
  } finally {
    process.env.PATH = previous;
  }
}

function inputOf(entry: Record<string, unknown>): Record<string, unknown> {
  return object(array(entry.input)[0]);
}

await test('agents 取证分页累加正文，并区分分页中断与重复游标', async (t) => {
  const interrupted = [
    turn('interrupted-turn', [message('interrupted-item', '已读正文')]),
  ];
  const duplicated = [
    turn('duplicate-turn', [message('duplicate-item', '第一份')]),
    turn('duplicate-turn-2', [message('duplicate-item-2', '第二份')]),
  ];
  const f = await investigate(t, {
    evidenceThreads: ['source', 'interrupted', 'duplicate'],
    steps: [
      {
        role: 'retro',
        threadId: 'retro-self',
        evidencePages: {
          source: {
            first: {
              result: {
                data: [turn('first-turn', [message('first-item', '第一页')])],
                nextCursor: 'page-2',
              },
            },
            'page-2': {
              result: {
                data: [turn('second-turn', [message('second-item', '第二页')])],
                nextCursor: null,
              },
            },
          },
          interrupted: {
            first: { result: { data: interrupted, nextCursor: 'broken-page' } },
            'broken-page': {
              error: { code: -32000, message: '存储读取中断' },
            },
          },
          duplicate: {
            first: {
              result: { data: [duplicated[0]], nextCursor: 'same-cursor' },
            },
            'same-cursor': {
              result: { data: [duplicated[1]], nextCursor: 'same-cursor' },
            },
          },
        },
        output: { summary: '分页调查', report: '按页读取正文。', findings: [] },
      },
    ],
  });
  assert.equal(f.record.error, null);
  const evidence = object(f.record.evidence);
  assert.equal(evidence.readableItems, 5);
  assert.deepEqual(
    array(evidence.threads).map((value) => object(value).threadId),
    ['source', 'interrupted', 'duplicate'],
  );
  assert.deepEqual(
    array(evidence.threads).map((value) => array(object(value).turns).length),
    [2, 1, 2],
  );
  assert.deepEqual(
    array(evidence.references).map((value) => object(value).itemId),
    [
      'first-item',
      'second-item',
      'interrupted-item',
      'duplicate-item',
      'duplicate-item-2',
    ],
  );
  const gaps = array(evidence.gaps).map(String);
  assert.ok(
    gaps.some((gap) =>
      /interrupted：分页中断 cursor=broken-page .*存储读取中断/.test(gap),
    ),
  );
  assert.ok(
    gaps.some(
      (gap) => gap === 'duplicate：分页中断 cursor=same-cursor 分页游标重复',
    ),
  );
  const trace = pages(f);
  assert.deepEqual(
    trace
      .filter((entry) => entry.method === 'thread/turns/list')
      .map((entry) => [entry.threadId, entry.cursor ?? null]),
    [
      ['source', null],
      ['source', 'page-2'],
      ['interrupted', null],
      ['interrupted', 'broken-page'],
      ['duplicate', null],
      ['duplicate', 'same-cursor'],
    ],
  );
  const prompt = prompts(f)[0]!;
  const marker = '实际读取的 Codex 会话正文与缺口：\n';
  assert.ok(prompt.includes(marker));
  const supplied = object(
    JSON.parse(prompt.slice(prompt.indexOf(marker) + marker.length)) as unknown,
  );
  for (const gap of gaps)
    assert.ok(array(supplied.gaps).includes(gap), String(gap));
  assert.deepEqual(
    array(supplied.references).map((value) => object(value).itemId),
    array(evidence.references).map((value) => object(value).itemId),
  );
});

await test('agents 取证递归父子会话、归档枚举、循环去重与归属排除', async (t) => {
  const child = { id: 'C', parentThreadId: 'T', cwd: '/delegated' };
  const archived = { id: 'archived-child', parentThreadId: 'T' };
  const grandchild = { id: 'G', parentThreadId: 'C' };
  const cycle = { id: 'T', parentThreadId: 'G' };
  const f = await investigate(t, {
    evidenceThreads: ['T'],
    excludedEvidenceThreads: ['other-run'],
    steps: [
      {
        role: 'retro',
        threadId: 'retro-self',
        evidenceChildren: {
          T: {
            'active:first': {
              result: {
                data: [{ parentThreadId: 'T' }, child, child],
                nextCursor: 'children-page-2',
              },
            },
            'active:children-page-2': {
              error: { code: -32000, message: '子会话索引读取中断' },
            },
            'archived:first': {
              result: {
                data: [
                  archived,
                  { id: 'retro-self', parentThreadId: 'T' },
                  { id: 'other-run', parentThreadId: 'T' },
                  { id: 'communication-only', parentThreadId: 'someone-else' },
                  { id: 'fork-only', parentThreadId: null, forkedFromId: 'T' },
                ],
                nextCursor: null,
              },
            },
          },
          C: {
            'active:first': {
              result: { data: [grandchild], nextCursor: null },
            },
          },
          G: {
            'active:first': { result: { data: [cycle], nextCursor: null } },
          },
        },
        evidencePages: {
          T: {
            first: {
              result: {
                data: [
                  turn('parent-turn', [
                    collab('spawn-c', 'spawnAgent', 'completed', 'T', 'C'),
                    collab(
                      'spawn-c-again',
                      'spawnAgent',
                      'completed',
                      'T',
                      'C',
                    ),
                    collab(
                      'send',
                      'sendInput',
                      'completed',
                      'T',
                      'communication-only',
                    ),
                    collab(
                      'wait',
                      'wait',
                      'completed',
                      'T',
                      'communication-only',
                    ),
                    collab(
                      'failed-spawn',
                      'spawnAgent',
                      'failed',
                      'T',
                      'failed-child',
                    ),
                    collab(
                      'pending-spawn',
                      'spawnAgent',
                      'inProgress',
                      'T',
                      'pending-child',
                    ),
                    collab(
                      'spawn-self',
                      'spawnAgent',
                      'completed',
                      'T',
                      'retro-self',
                    ),
                    collab(
                      'spawn-other',
                      'spawnAgent',
                      'completed',
                      'T',
                      'other-run',
                    ),
                    {
                      id: 'activity-only',
                      type: 'subAgentActivity',
                      kind: 'running',
                      agentThreadId: 'activity-only-child',
                      agentPath: '/root/child',
                    },
                    collab(
                      'spoofed-sender',
                      'spawnAgent',
                      'completed',
                      'someone-else',
                      'unowned',
                    ),
                  ]),
                ],
                nextCursor: null,
              },
            },
          },
          C: {
            first: {
              result: {
                data: [
                  turn('nested-turn', [
                    collab(
                      'spawn-grandchild',
                      'spawnAgent',
                      'completed',
                      'C',
                      'G',
                    ),
                  ]),
                ],
                nextCursor: null,
              },
            },
          },
          G: {
            first: {
              result: {
                data: [
                  turn('child-turn', [
                    message('child-message', '后代发现缺少检查'),
                  ]),
                ],
                nextCursor: null,
              },
            },
          },
          'archived-child': {
            first: {
              result: {
                data: [
                  turn('archived-turn', [
                    message('archived-message', '已归档委派工作'),
                  ]),
                ],
                nextCursor: null,
              },
            },
          },
        },
        output: {
          summary: '递归调查',
          report: '后代与归档会话均已读取。',
          findings: [
            {
              severity: 'high',
              finding: '增加检查',
              evidence: [
                {
                  threadId: 'G',
                  turnId: 'child-turn',
                  itemId: 'child-message',
                },
              ],
            },
          ],
        },
      },
    ],
  });
  assert.equal(f.record.error, null);
  const evidence = object(f.record.evidence);
  assert.deepEqual(
    array(evidence.threads).map((value) => object(value).threadId),
    ['T', 'C', 'archived-child', 'G'],
  );
  const threads = new Map(
    array(evidence.threads).map((value) => {
      const entry = object(value);
      return [String(entry.threadId), entry];
    }),
  );
  assert.deepEqual(threads.get('C')?.origins, [
    { kind: 'parentThreadId', parentThreadId: 'T', metadata: child },
    {
      kind: 'spawnAgent',
      parentThreadId: 'T',
      turnId: 'parent-turn',
      itemId: 'spawn-c',
    },
    {
      kind: 'spawnAgent',
      parentThreadId: 'T',
      turnId: 'parent-turn',
      itemId: 'spawn-c-again',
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
  for (const excluded of [
    'retro-self',
    'other-run',
    'communication-only',
    'fork-only',
    'failed-child',
    'pending-child',
    'activity-only-child',
    'unowned',
  ])
    assert.equal(threads.has(excluded), false, excluded);
  const gaps = array(evidence.gaps).map(String);
  assert.equal(gaps.length, 2);
  assert.match(
    gaps[0]!,
    /T.*archived=false cursor=first data\[0\].*thread\.id/,
  );
  assert.equal(
    gaps[1],
    'T：子会话元数据读取失败 archived=false cursor=children-page-2 {"code":-32000,"message":"子会话索引读取中断"}',
  );
  const references = array(evidence.references).map(object);
  assert.equal(
    new Set(
      references.map(
        (value) =>
          `${String(value.threadId)}/${String(value.turnId)}/${String(value.itemId)}`,
      ),
    ).size,
    references.length,
  );
  assert.ok(
    references.some(
      (value) =>
        value.threadId === 'G' &&
        value.turnId === 'child-turn' &&
        value.itemId === 'child-message',
    ),
  );
  const trace = pages(f);
  assert.deepEqual(
    trace
      .filter((entry) => entry.method === 'thread/turns/list')
      .map((entry) => entry.threadId),
    ['T', 'C', 'archived-child', 'G'],
  );
  const childLists = trace.filter((entry) => entry.method === 'thread/list');
  assert.deepEqual(
    childLists.map((entry) => [
      entry.parentThreadId,
      entry.archived,
      entry.cursor ?? null,
    ]),
    [
      ['T', false, null],
      ['T', false, 'children-page-2'],
      ['T', true, null],
      ['C', false, null],
      ['C', true, null],
      ['archived-child', false, null],
      ['archived-child', true, null],
      ['G', false, null],
      ['G', true, null],
    ],
  );
  for (const entry of childLists) {
    assert.deepEqual(entry.sourceKinds, [
      'subAgent',
      'subAgentReview',
      'subAgentCompact',
      'subAgentThreadSpawn',
      'subAgentOther',
    ]);
    assert.deepEqual(entry.modelProviders, []);
    assert.equal(entry.limit, 100);
  }
  assert.equal(array(object(threads.get('C')).turns).length, 1);
  const prompt = prompts(f)[0]!;
  const marker = '实际读取的 Codex 会话正文与缺口：\n';
  const supplied = object(
    JSON.parse(prompt.slice(prompt.indexOf(marker) + marker.length)) as unknown,
  );
  assert.deepEqual(
    array(supplied.threads).map((value) => object(value).threadId),
    ['T', 'C', 'archived-child', 'G'],
  );
  assert.deepEqual(array(supplied.gaps), array(evidence.gaps));
});

await test('agents 取证记录协议能力限制并保留可读正文或缺口报告', async (t) => {
  await t.test('thread/list 缺少接口', async (t) => {
    const f = await investigate(t, {
      evidenceThreads: ['T'],
      steps: [
        {
          role: 'retro',
          threadId: 'retro-self',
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
                    turn('source-turn', [
                      message('source-item', '仍可读的正文'),
                    ]),
                  ],
                  nextCursor: null,
                },
              },
            },
          },
          output: {
            summary: '能力受限',
            report: '子会话无法枚举，但正文仍可读。',
            findings: [
              {
                severity: 'high',
                finding: '保留可核查引用',
                evidence: [
                  {
                    threadId: 'T',
                    turnId: 'source-turn',
                    itemId: 'source-item',
                  },
                ],
              },
            ],
          },
        },
      ],
    });
    assert.equal(f.record.error, null);
    const evidence = object(f.record.evidence);
    assert.equal(evidence.readableItems, 1);
    assert.deepEqual(array(evidence.references), [
      { threadId: 'T', turnId: 'source-turn', itemId: 'source-item' },
    ]);
    assert.deepEqual(array(object(array(evidence.threads)[0]).turns), [
      turn('source-turn', [message('source-item', '仍可读的正文')]),
    ]);
    const gaps = array(evidence.gaps).map(String);
    assert.equal(gaps.length, 1);
    assert.match(gaps[0]!, /T：能力限制：Codex 缺少 thread\/list/);
    assert.match(
      gaps[0]!,
      /archived=false cursor=first .*旧版没有子会话枚举接口/,
    );
    const trace = pages(f);
    assert.deepEqual(
      trace
        .filter((entry) => entry.method === 'thread/list')
        .map((entry) => entry.archived),
      [false],
    );
    assert.match(prompts(f)[0]!, /能力限制：Codex 缺少 thread\/list/);
    assert.match(prompts(f)[0]!, /source-item/);
  });
  await t.test('thread/turns/list 缺少接口', async (t) => {
    const f = await investigate(t, {
      evidenceThreads: ['T'],
      steps: [
        {
          role: 'retro',
          threadId: 'retro-self',
          evidencePages: {
            T: {
              first: { error: { code: -32601, message: 'Method not found' } },
            },
          },
          output: {
            summary: '取证受限',
            report: '正文不可读取，已保留具体缺口。',
            findings: [],
          },
        },
      ],
    });
    assert.equal(f.record.error, null);
    const evidence = object(f.record.evidence);
    assert.equal(evidence.readableItems, 0);
    assert.deepEqual(evidence.references, []);
    const gaps = array(evidence.gaps).map(String);
    assert.ok(
      gaps.some((gap) =>
        /^T：能力限制：Codex 缺少 thread\/turns\/list 读取接口；正文不可读 .*Method not found/.test(
          gap,
        ),
      ),
    );
    assert.ok(
      gaps.some((gap) => gap === 'T：正文不可读，没有可调查的会话条目'),
    );
    assert.deepEqual(array(object(f.record.result).findings), []);
    const prompt = prompts(f)[0]!;
    assert.match(prompt, /能力限制：Codex 缺少 thread\/turns\/list/);
    assert.match(prompt, /正文不可读，没有可调查的会话条目/);
  });
});

await test('agents 取证纠正不可核实引用并接受后续合法结果', async (t) => {
  const valid = {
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
  await t.test('其他运行条目', async (t) => {
    const f = await investigate(t, {
      evidenceThreads: ['source'],
      excludedEvidenceThreads: ['other-run'],
      steps: [
        {
          role: 'retro',
          threadId: 'retro-self',
          evidencePages: {
            source: {
              first: {
                result: {
                  data: [
                    turn('source-turn', [message('source-item', '可读正文')]),
                  ],
                  nextCursor: null,
                },
              },
            },
          },
          replies: [
            {
              ...valid,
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
            valid,
          ],
        },
      ],
    });
    assert.equal(f.record.error, null);
    assert.deepEqual(f.record.result, { role: 'retro', ...valid });
    assert.equal(f.record.turns.length, 2);
    assert.match(
      String(f.record.turns[0]?.validationError),
      /建议引用不在实际可读会话条目中：other-run\/hidden-turn\/hidden-item/,
    );
    assert.equal(f.record.turns[1]?.validationError, null);
    const sent = pages(f).filter(
      (entry) => entry.role === 'retro' && Array.isArray(entry.input),
    );
    assert.equal(sent.length, 2);
    assert.match(
      text(inputOf(sent[0]!).text),
      /实际读取的 Codex 会话正文与缺口/,
    );
    const correction = text(inputOf(sent[1]!).text);
    assert.match(correction, /只纠正最终输出格式/);
    assert.match(correction, /校验错误：Error: 建议引用不在实际可读会话条目中/);
    assert.match(correction, /hidden-item/);
    assert.match(correction, /要求：\{"summary":"摘要"/);
  });
  await t.test('首个回复引用自身线程', async (t) => {
    const f = await investigate(t, {
      evidenceThreads: ['source'],
      steps: [
        {
          role: 'retro',
          threadId: 'retro-self',
          evidencePages: {
            source: {
              first: {
                result: {
                  data: [
                    turn('source-turn', [message('source-item', '可读正文')]),
                  ],
                  nextCursor: null,
                },
              },
            },
          },
          replies: [
            {
              ...valid,
              findings: [
                {
                  severity: 'high',
                  finding: '自我引用',
                  evidence: [
                    {
                      threadId: 'retro-self',
                      turnId: '1',
                      itemId: 'message',
                    },
                  ],
                },
              ],
            },
            valid,
          ],
        },
      ],
    });
    assert.equal(f.record.error, null);
    assert.deepEqual(f.record.result, { role: 'retro', ...valid });
    assert.equal(f.record.turns.length, 2);
    assert.match(
      String(f.record.turns[0]?.validationError),
      /建议引用不在实际可读会话条目中：retro-self\/1\/message/,
    );
    assert.equal(f.record.turns[1]?.validationError, null);
    const sent = pages(f).filter(
      (entry) => entry.role === 'retro' && Array.isArray(entry.input),
    );
    assert.match(text(inputOf(sent[1]!).text), /只纠正最终输出格式/);
    assert.match(
      text(inputOf(sent[1]!).text),
      /校验错误：Error: 建议引用不在实际可读会话条目中：retro-self\/1\/message/,
    );
  });
  await t.test('不可读条目与自身线程', async (t) => {
    const f = await investigate(t, {
      evidenceThreads: ['source'],
      steps: [
        {
          role: 'retro',
          threadId: 'retro-self',
          evidencePages: {
            source: {
              first: {
                result: {
                  data: [
                    turn('source-turn', [
                      message('source-item', '可读正文'),
                      message('unreadable-item', ''),
                    ]),
                  ],
                  nextCursor: null,
                },
              },
            },
          },
          replies: [
            {
              ...valid,
              findings: [
                {
                  severity: 'high',
                  finding: '不可读条目',
                  evidence: [
                    {
                      threadId: 'source',
                      turnId: 'source-turn',
                      itemId: 'unreadable-item',
                    },
                  ],
                },
              ],
            },
            {
              ...valid,
              findings: [
                {
                  severity: 'high',
                  finding: '自我引用',
                  evidence: [
                    {
                      threadId: 'retro-self',
                      turnId: '1',
                      itemId: 'message',
                    },
                  ],
                },
              ],
            },
            valid,
          ],
        },
      ],
    });
    assert.equal(f.record.error, null);
    assert.deepEqual(f.record.result, { role: 'retro', ...valid });
    assert.equal(f.record.turns.length, 3);
    assert.match(
      String(f.record.turns[0]?.validationError),
      /建议引用不在实际可读会话条目中：source\/source-turn\/unreadable-item/,
    );
    assert.match(
      String(f.record.turns[1]?.validationError),
      /建议引用不在实际可读会话条目中：retro-self\/1\/message/,
    );
    assert.equal(f.record.turns[2]?.validationError, null);
    const sent = pages(f).filter(
      (entry) => entry.role === 'retro' && Array.isArray(entry.input),
    );
    assert.equal(sent.length, 3);
    assert.match(
      text(inputOf(sent[1]!).text),
      /校验错误：Error: 建议引用不在实际可读会话条目中：source\/source-turn\/unreadable-item/,
    );
    assert.match(
      text(inputOf(sent[2]!).text),
      /校验错误：Error: 建议引用不在实际可读会话条目中：retro-self\/1\/message/,
    );
    for (const entry of sent.slice(1)) {
      assert.match(text(inputOf(entry).text), /只纠正最终输出格式/);
      assert.match(text(inputOf(entry).text), /要求：\{"summary":"摘要"/);
    }
    const evidence = object(f.record.evidence);
    assert.deepEqual(
      array(evidence.threads).map((value) => object(value).threadId),
      ['source'],
    );
    assert.equal(
      array(evidence.references).some(
        (value) => object(value).threadId === 'retro-self',
      ),
      false,
    );
  });
});

await test('agents 取证正文全不可读时保留缺口报告与实际提示词材料', async (t) => {
  const emptyTurns = [
    turn('empty-turn', []),
    turn('blank-turn', [
      message('blank-message', ''),
      { id: 'blank-user', type: 'userMessage', content: [] },
      {
        id: 'empty-reasoning',
        type: 'reasoning',
        summary: [],
        content: [],
      },
      { id: 'missing-output', type: 'functionCallOutput', name: 'tool' },
    ]),
  ];
  const f = await investigate(t, {
    evidenceThreads: ['empty', 'denied'],
    steps: [
      {
        role: 'retro',
        threadId: 'retro-self',
        evidencePages: {
          empty: {
            first: { result: { data: emptyTurns, nextCursor: null } },
          },
          denied: {
            first: { error: { code: -32000, message: '正文无访问权限' } },
          },
        },
        output: {
          summary: '会话正文无法调查',
          report:
            '会话正文全部不可读，已保留原始记录与具体缺口；没有环境建议。',
          findings: [],
        },
      },
    ],
  });
  assert.equal(f.record.error, null);
  const evidence = object(f.record.evidence);
  assert.equal(evidence.readableItems, 0);
  assert.deepEqual(evidence.references, []);
  assert.deepEqual(
    array(evidence.threads).map((value) => object(value).threadId),
    ['empty', 'denied'],
  );
  assert.deepEqual(array(object(array(evidence.threads)[0]).turns), emptyTurns);
  assert.deepEqual(array(object(array(evidence.threads)[1]).turns), []);
  const gaps = array(evidence.gaps).map(String);
  assert.ok(gaps.includes('empty：正文不可读，没有可调查的会话条目'));
  assert.ok(
    gaps.some((gap) => /denied：正文不可读 .*正文无访问权限/.test(gap)),
  );
  assert.ok(gaps.includes('denied：正文不可读，没有可调查的会话条目'));
  assert.ok(gaps.some((gap) => /blank-message.*正文不可读/.test(gap)));
  assert.ok(gaps.some((gap) => /missing-output.*字段缺失.*output/.test(gap)));
  assert.deepEqual(f.record.result, {
    role: 'retro',
    summary: '会话正文无法调查',
    report: '会话正文全部不可读，已保留原始记录与具体缺口；没有环境建议。',
    findings: [],
  });
  const prompt = prompts(f)[0]!;
  const marker = '实际读取的 Codex 会话正文与缺口：\n';
  assert.ok(prompt.includes(marker));
  const supplied = object(
    JSON.parse(prompt.slice(prompt.indexOf(marker) + marker.length)) as unknown,
  );
  assert.equal(supplied.readableItems, 0);
  assert.deepEqual(supplied.references, []);
  for (const gap of gaps) assert.ok(array(supplied.gaps).includes(gap), gap);
});
