import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectTurns } from '../dist/modules/agents/evidence.js';
import type { SessionEvidence } from '../dist/modules/agents/evidence.js';

function array(value: unknown): unknown[] {
  assert.ok(Array.isArray(value));
  return value;
}
// 只验证 agents 的正文解释；coverage、提示词与报告持久化由 CLI 接线测试覆盖。
function inspect(turns: unknown[]): SessionEvidence {
  const original = structuredClone(turns);
  const evidence: SessionEvidence = {
    threads: [],
    references: [],
    readableItems: 0,
    gaps: [],
  };
  inspectTurns(evidence, 'source', turns, 0, () =>
    assert.fail('这些条目不应发现子会话'),
  );
  assert.deepEqual(turns, original, '正文检查不能修改原始材料');
  return evidence;
}

await test('agents 空正文和空 turn 不产生可读引用', () => {
  const evidence = inspect([
    { id: 'empty-turn', items: [] },
    {
      id: 'blank-turn',
      items: [
        { id: 'blank-message', type: 'agentMessage', text: '' },
        { id: 'blank-user', type: 'userMessage', content: [] },
      ],
    },
  ]);
  assert.equal(evidence.readableItems, 0);
  assert.deepEqual(evidence.references, []);
  assert.match(JSON.stringify(evidence.gaps), /blank-message.*正文不可读/);
  assert.match(JSON.stringify(evidence.gaps), /blank-user.*正文不可读/);
});

await test('agents 缺失工具输出保留原始材料但不计为可读引用', () => {
  const turns = [
    {
      id: 'source-turn',
      items: [
        { id: 'missing-output', type: 'functionCallOutput', name: 'tool' },
      ],
    },
  ];
  const evidence = inspect(turns);
  assert.equal(evidence.readableItems, 0);

  assert.deepEqual(evidence.references, []);
  assert.match(
    JSON.stringify(evidence.gaps),
    /missing-output.*字段缺失.*output/,
  );
  assert.match(JSON.stringify(evidence.gaps), /missing-output.*正文不可读/);
});

await test('agents 用户消息按嵌套内容判断正文，空文本和元数据不能充当引用', async (t) => {
  for (const [name, message, visible, refs, fieldGap] of [
    ['空文本', { content: [{ type: 'text', text: '' }] }, false, [], false],
    [
      '空白文本及可读消息',
      { content: [{ type: 'text', text: '  ' }] },
      true,
      ['visible-message'],
      false,
    ],
    ['嵌套字段错误', { content: [{ type: 'text', text: 7 }] }, false, [], true],
    [
      '缺 content 但有额外 text',
      { text: '不能替代 content 的额外字段' },
      false,
      [],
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
      ['user-input'],
      false,
    ],
  ] as const) {
    await t.test(name, () => {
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
      const evidence = inspect(turns);
      assert.equal(evidence.readableItems, refs.length);

      assert.deepEqual(
        evidence.references,
        refs.map((itemId) => ({
          threadId: 'source',
          turnId: 'source-turn',
          itemId,
        })),
      );
      if (refs.some((ref) => ref === 'user-input'))
        assert.deepEqual(evidence.gaps, []);
      else
        assert.match(JSON.stringify(evidence.gaps), /user-input.*正文不可读/);
      assert.equal(
        /字段缺失|字段无效/.test(JSON.stringify(evidence.gaps)),
        fieldGap,
      );
    });
  }
});

await test('agents 已知类型缺必需字段或正文为空时不能由额外元数据充当引用', () => {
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
  const evidence = inspect(turns);
  assert.equal(evidence.readableItems, 1);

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

await test('agents 合法工具操作与结构化正文在字段校验后仍可引用', () => {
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
  const evidence = inspect(turns);
  assert.equal(evidence.readableItems, items.length);
  assert.deepEqual(evidence.gaps, []);

  assert.deepEqual(
    evidence.references,
    items.map((item) => ({
      threadId: 'source',
      turnId: 'source-turn',
      itemId: item.id,
    })),
  );
});

await test('agents 空 reasoning 不充当可读正文或引用，并区分合法空值与字段错误', async (t) => {
  for (const [name, reasoning, visible, invalid] of [
    ['空数组', { summary: [], content: [] }, false, false],
    ['默认空数组', {}, false, false],
    ['空白正文', { summary: [' '], content: [''] }, true, false],
    ['字段错误', { summary: null, content: [1] }, true, true],
  ] as const) {
    await t.test(name, () => {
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
      const evidence = inspect(turns);
      assert.equal(evidence.readableItems, visible ? 1 : 0);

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
    });
  }
});

await test('agents 合法 contextCompaction 标记不制造正文缺口并保留可读 reasoning 引用', async (t) => {
  for (const [name, items, missingId, refs] of [
    [
      '仅事件标记',
      [{ id: 'compaction', type: 'contextCompaction' }],
      false,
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
      false,
      [
        'visible-message',
        'reasoning-summary',
        'reasoning-content',
        'compaction',
      ],
    ],
    ['事件标记缺 ID', [{ type: 'contextCompaction' }], true, []],
  ] as const) {
    await t.test(name, () => {
      const turns = [{ id: 'source-turn', items }];
      const evidence = inspect(turns);
      assert.equal(evidence.readableItems, items.length);

      assert.deepEqual(
        evidence.references,
        refs.map((itemId) => ({
          threadId: 'source',
          turnId: 'source-turn',
          itemId,
        })),
      );
      if (!missingId) assert.deepEqual(evidence.gaps, []);
      else
        assert.deepEqual(evidence.gaps, [
          'source/source-turn/item[0]：字段缺失 item.id',
        ]);
    });
  }
});
