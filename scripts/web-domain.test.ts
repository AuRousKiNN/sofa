import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { isRecord, loadBundledModule } from './fixtures/web-test-harness.ts';

function hasFunctions(
  value: Record<string, unknown>,
  names: readonly string[],
): boolean {
  return names.every((name) => typeof value[name] === 'function');
}

async function loadPureDomainModule<T>(
  entryPoint: string,
  guard: (value: unknown) => value is T,
): Promise<T> {
  return loadBundledModule({
    entryPoint,
    platform: 'neutral',
    stubAssets: false,
    resolveExternal: (specifier: string) => {
      throw new Error(`L1 领域层禁止任何运行时外部依赖：${specifier}`);
    },
    guard,
    errorMessage: `领域模块 ${entryPoint} 导出不符合预期形状`,
  });
}

interface StatusPresentation {
  status: string;
  tone: 'info' | 'success' | 'danger' | 'warning' | 'neutral';
  label: string;
  category: 'execution' | 'judgment';
  categoryLabel: string;
}

interface StageMeta {
  key: string;
  label: string;
  shortLabel: string;
  kind: 'role' | 'program';
  description: string;
}

interface DomainModule {
  normalizeDomainStatus: (raw: string | null | undefined) => string;
  getStatusPresentation: (
    raw: string | null | undefined,
    categoryOverride?: 'execution' | 'judgment',
  ) => StatusPresentation;
  getStageMeta: (key: string) => StageMeta;
  getStageLabel: (key: string) => string;
  isRoleStage: (key: string) => boolean;
}

await test('L1 静态边界：apps/web/src/domain 零 React/DOM/Node 依赖且仅类型导入 API', () => {
  const domainDir = resolve('apps/web/src/domain');
  const files = readdirSync(domainDir).filter((name) => name.endsWith('.ts'));
  assert.ok(files.length > 0, 'domain directory should contain .ts files');

  const forbiddenGlobals = new Set([
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'Element',
    'Node',
    'localStorage',
    'sessionStorage',
  ]);

  for (const fileName of files) {
    const filePath = join(domainDir, fileName);
    const content = readFileSync(filePath, 'utf8');
    const source = ts.createSourceFile(
      filePath,
      content,
      ts.ScriptTarget.Latest,
      true,
    );

    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node)) {
        const spec = node.moduleSpecifier;
        if (ts.isStringLiteral(spec)) {
          const text = spec.text;
          if (text.startsWith('../api')) {
            assert.equal(
              node.importClause?.isTypeOnly,
              true,
              `${fileName} 仅允许 import type 导入 API: ${text}`,
            );
          } else {
            assert.ok(
              text.startsWith('./'),
              `${fileName} 不允许导入非同层模块或第三方包: ${text}`,
            );
          }
        }
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
        const spec = node.moduleSpecifier;
        if (ts.isStringLiteral(spec)) {
          assert.ok(
            spec.text.startsWith('./'),
            `${fileName} 仅允许再导出同层模块: ${spec.text}`,
          );
        }
      } else if (ts.isIdentifier(node) && forbiddenGlobals.has(node.text)) {
        const parent = node.parent;
        const isPropertyName =
          (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          (ts.isPropertyAssignment(parent) && parent.name === node) ||
          (ts.isPropertySignature(parent) && parent.name === node);
        if (!isPropertyName) {
          assert.fail(`${fileName} 禁止引用 DOM 全局对象 ${node.text}`);
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(source);
  }
});

function isDomainModule(value: unknown): value is DomainModule {
  return (
    isRecord(value) &&
    hasFunctions(value, [
      'normalizeDomainStatus',
      'getStatusPresentation',
      'getStageMeta',
      'getStageLabel',
      'isRoleStage',
    ])
  );
}

await test('status.ts：九大领域状态映射至五套语义色阶、中文文案并区分执行状态与业务判定', async () => {
  const domain = await loadPureDomainModule(
    'apps/web/src/domain/index.ts',
    isDomainModule,
  );

  const expected: Array<
    [
      string,
      'info' | 'success' | 'danger' | 'warning' | 'neutral',
      'execution' | 'judgment',
    ]
  > = [
    ['running', 'info', 'execution'],
    ['completed', 'success', 'execution'],
    ['interrupted', 'warning', 'execution'],
    ['pending', 'neutral', 'execution'],
    ['passed', 'success', 'judgment'],
    ['failed', 'danger', 'judgment'],
    ['approved', 'success', 'judgment'],
    ['rejected', 'danger', 'judgment'],
    ['unknown', 'neutral', 'judgment'],
  ];

  for (const [status, tone, category] of expected) {
    const info = domain.getStatusPresentation(status);
    assert.equal(info.status, status);
    assert.equal(info.tone, tone);
    assert.equal(info.category, category);
    assert.ok(info.label.length > 0);
  }

  assert.equal(domain.normalizeDomainStatus('bogus'), 'unknown');
  assert.equal(domain.normalizeDomainStatus(null), 'unknown');
  assert.equal(
    domain.getStatusPresentation('unknown', 'execution').category,
    'execution',
  );

  assert.equal(domain.isRoleStage('builder'), true);
  assert.equal(domain.isRoleStage('retro'), true);
  assert.equal(domain.isRoleStage('quality'), false);
  assert.equal(domain.getStageMeta('implementation-commit').kind, 'program');
  assert.equal(domain.getStageLabel('reviewer').length > 0, true);
  assert.equal(domain.getStageMeta('custom-step').label, 'custom-step');
});

interface UsageSummary {
  tokens: {
    input: number | null;
    cachedInput: number | null;
    output: number | null;
    thinking: number | null;
    total: number | null;
  };
  stages: number;
  simulated: boolean;
  cacheHitPct: number | null;
  context: {
    lastTokens: number | null;
    contextWindow: number | null;
    contextPct: number | null;
    threshold: 'normal' | 'warning' | 'danger' | null;
  };
}

interface FormatModule extends DomainModule {
  EXPLICIT_UNKNOWN: string;
  explicitUnknown: (value: string | number | null | undefined) => string;
  computeElapsedMs: (params: {
    startedAt: string | null | undefined;
    endedAt?: string | null | undefined;
    nowMs?: number | undefined;
  }) => number | null;
  formatDurationMs: (ms: number | null | undefined) => string;
  formatTimestamp: (
    iso: string | null | undefined,
    options?: { timeZone?: string; includeYear?: boolean },
  ) => string;
  formatClockTime: (
    iso: string | null | undefined,
    options?: { timeZone?: string },
  ) => string;
  shortSha: (sha: string | null | undefined, length?: number) => string;
  truncatePathMiddle: (
    path: string | null | undefined,
    maxLength?: number,
  ) => string;
  extractRequestSummary: (
    request: unknown,
    specification?: string | null,
  ) => string | null;
  formatTokens: (n: number | null | undefined) => string;
  summarizeUsage: (usage: unknown) => UsageSummary | null;
  toTokenBreakdownRows: (summary: UsageSummary | null) => Array<{
    key: string;
    label: string;
    value: number | null;
    formatted: string;
  }>;
  extractContextWindowStats: (usage: unknown) => UsageSummary['context'];
  extractAgentExecutionMeta: (result: unknown) => {
    model: string | null;
    provider: string | null;
    reasoningEffort: string | null;
    fast: boolean | null;
    subagents: boolean | null;
  };
  modelIconPath: (
    model: string | null | undefined,
    provider?: string | null,
  ) => string | null;
  compactShellCommand: (input: string | null | undefined) => string;
  shortCommandLabel: (cmd: {
    id: string;
    name: string;
    command: string;
    args: unknown;
  }) => string;
}

function isFormatModule(value: unknown): value is FormatModule {
  return (
    isRecord(value) &&
    typeof value.EXPLICIT_UNKNOWN === 'string' &&
    hasFunctions(value, [
      'explicitUnknown',
      'computeElapsedMs',
      'formatDurationMs',
      'formatTimestamp',
      'formatClockTime',
      'shortSha',
      'truncatePathMiddle',
      'extractRequestSummary',
      'formatTokens',
      'summarizeUsage',
      'toTokenBreakdownRows',
      'extractContextWindowStats',
      'extractAgentExecutionMeta',
      'modelIconPath',
      'compactShellCommand',
      'shortCommandLabel',
    ]) &&
    isDomainModule(value)
  );
}

await test('format.ts：耗时、时间戳、路径中间截断、需求摘要、Token 不双算与三段阈值及未知兜底', async () => {
  const domain = await loadPureDomainModule(
    'apps/web/src/domain/index.ts',
    isFormatModule,
  );

  assert.equal(domain.EXPLICIT_UNKNOWN, '未知');
  assert.equal(domain.explicitUnknown(null), '未知');
  assert.equal(domain.explicitUnknown(undefined), '未知');
  assert.equal(domain.explicitUnknown(''), '未知');
  assert.equal(domain.explicitUnknown(0), '0');

  assert.equal(domain.formatDurationMs(null), '未知');
  assert.equal(domain.formatDurationMs(-5), '未知');
  assert.equal(domain.formatDurationMs(0), '0ms');
  assert.equal(domain.formatDurationMs(390), '390ms');
  assert.equal(domain.formatDurationMs(1500), '1.5s');
  assert.equal(domain.formatDurationMs(65_000), '1m 05s');
  assert.equal(domain.formatDurationMs(3_660_000), '1h 01m');
  assert.equal(
    domain.computeElapsedMs({
      startedAt: '2026-11-24T00:00:00.000Z',
      endedAt: '2026-11-24T00:00:05.000Z',
    }),
    5000,
  );
  assert.equal(
    domain.computeElapsedMs({
      startedAt: '2026-11-24T00:00:00.000Z',
      endedAt: null,
      nowMs: Date.parse('2026-11-24T00:00:12.000Z'),
    }),
    12_000,
  );

  assert.equal(domain.formatTimestamp(null), '未知');
  assert.equal(domain.formatTimestamp('not-a-date'), '未知');
  assert.equal(
    domain.formatTimestamp('2026-11-24T05:06:07.000Z', {
      timeZone: 'UTC',
      includeYear: true,
    }),
    '2026-11-24 05:06:07',
  );
  assert.equal(
    domain.formatClockTime('2026-11-24T05:06:07.000Z', { timeZone: 'UTC' }),
    '05:06:07',
  );

  assert.equal(domain.shortSha(null), '未知');
  assert.equal(domain.shortSha('3c19e0abcdef1234'), '3c19e0a');
  assert.equal(domain.shortSha('abc'), 'abc');

  assert.equal(domain.truncatePathMiddle(null), '未知');
  assert.equal(domain.truncatePathMiddle('/repo/short', 42), '/repo/short');
  const spacedLongPath =
    '/Users/aurous/Documents/GitHub/my-long-workspace-dir ';
  const truncated = domain.truncatePathMiddle(spacedLongPath, 30);
  assert.equal(truncated.length, 30);
  assert.ok(truncated.includes('…'));
  assert.ok(truncated.endsWith('workspace-dir '));

  assert.equal(domain.extractRequestSummary(null, null), null);
  assert.equal(
    domain.extractRequestSummary({ version: 2, text: null }, null),
    null,
  );
  assert.equal(
    domain.extractRequestSummary({ version: 2, text: '未知' }, null),
    '未知',
  );
  assert.equal(
    domain.extractRequestSummary(
      { version: 2, text: '实现矩阵', issue: '#42' },
      null,
    ),
    '#42 · 实现矩阵',
  );
  assert.equal(
    domain.extractRequestSummary({ version: 2, text: null }, 'docs/spec.md'),
    'docs/spec.md',
  );

  // Token 汇总：null 兜底为未知，0 保持为 0，不叠加 cachedInput/reasoningOutput
  assert.equal(domain.summarizeUsage(null), null);
  const emptyRows = domain.toTokenBreakdownRows(null);
  assert.equal(emptyRows.length, 5);
  assert.ok(emptyRows.every((r) => r.value === null && r.formatted === '未知'));

  const zeroSummary = domain.summarizeUsage({
    total: {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: 0,
    },
  });
  assert.ok(zeroSummary);
  assert.deepEqual(zeroSummary.tokens, {
    input: 0,
    cachedInput: 0,
    output: 0,
    thinking: 0,
    total: 0,
  });
  assert.equal(domain.formatTokens(0), '0');
  assert.equal(domain.formatTokens(null), '未知');

  const multiStage = domain.summarizeUsage([
    {
      round: 0,
      role: 'builder',
      usage: {
        modelContextWindow: 200_000,
        last: { totalTokens: 148_000 }, // 74% -> normal
        total: {
          inputTokens: 1000,
          cachedInputTokens: 400,
          outputTokens: 200,
          reasoningOutputTokens: 50,
          totalTokens: 1200,
        },
      },
    },
    {
      round: 0,
      role: 'reviewer',
      usage: {
        simulated: true,
        modelContextWindow: 100_000,
        last: { totalTokens: 90_000 }, // 90% -> danger
        total: {
          inputTokens: 500,
          cachedInputTokens: 100,
          outputTokens: 100,
        },
      },
    },
  ]);
  assert.ok(multiStage);
  assert.deepEqual(multiStage.tokens, {
    input: 1500,
    cachedInput: 500,
    output: 300,
    thinking: 50,
    total: 1800,
  });
  assert.equal(multiStage.stages, 2);
  assert.equal(multiStage.simulated, true);
  assert.equal(multiStage.cacheHitPct, 33);
  assert.equal(
    domain.extractContextWindowStats({
      modelContextWindow: 100_000,
      last: { totalTokens: 74_000 },
    }).threshold,
    'normal',
  );
  assert.equal(
    domain.extractContextWindowStats({
      modelContextWindow: 100_000,
      last: { totalTokens: 75_000 },
    }).threshold,
    'warning',
  );
  assert.equal(
    domain.extractContextWindowStats({
      modelContextWindow: 100_000,
      last: { totalTokens: 90_000 },
    }).threshold,
    'danger',
  );

  // modelProvider 回退
  assert.deepEqual(
    domain.extractAgentExecutionMeta({
      actual: {
        model: 'gpt-5',
        modelProvider: 'openai',
        reasoningEffort: 'high',
      },
      settings: { model: 'gpt-4', provider: 'fallback', fast: true },
    }),
    {
      model: 'gpt-5',
      provider: 'openai',
      reasoningEffort: 'high',
      fast: true,
      subagents: null,
    },
  );
  assert.equal(domain.modelIconPath('gpt-5', 'openai'), '/models/openai.png');
  assert.equal(domain.modelIconPath('mock-model', 'openai'), null);
  assert.equal(
    domain.compactShellCommand('/bin/zsh -lc "pnpm run test"'),
    'pnpm run test',
  );
});

interface MatrixModule extends FormatModule {
  buildStageMatrix: (detail: unknown) => {
    columns: Array<{
      key: string;
      label: string;
      shortLabel: string;
      kind: string;
    }>;
    rounds: Array<{
      round: number;
      cells: Record<
        string,
        {
          stageId: string;
          stageKey: string;
          round: number;
          status: string;
          attemptCount: number;
          latestAttemptId: string | null;
          attempts: Array<{ attemptId: string; status: string }>;
        }
      >;
    }>;
  };
  selectDefaultAttemptId: (detail: unknown) => string | null;
  getRoundGateStages: (
    detail: unknown,
    round: number,
  ) => Array<{
    stageId: string;
    key: string;
    status: string;
    targetAttemptId: string | null;
  }>;
}

function isMatrixModule(value: unknown): value is MatrixModule {
  return (
    isRecord(value) &&
    hasFunctions(value, [
      'buildStageMatrix',
      'selectDefaultAttemptId',
      'getRoundGateStages',
    ]) &&
    isFormatModule(value)
  );
}

await test('matrix.ts：轮次 × 阶段矩阵构建、业务判定语义覆盖、同轮门禁与默认聚焦优先级', async () => {
  const domain = await loadPureDomainModule(
    'apps/web/src/domain/index.ts',
    isMatrixModule,
  );

  const makeDetail = (stages: unknown[]) => ({
    id: 'run-1',
    checkout: '/repo/app',
    project: 'App',
    workflow: 'build',
    request: { version: 2, text: 'demo' },
    specification: null,
    startedAt: '2026-11-24T00:00:00.000Z',
    endedAt: null,
    status: 'running',
    acceptance: 'unknown',
    error: null,
    usage: null,
    usageByAttempt: [],
    executions: [],
    stages,
  });

  // 1. 优先选首个 running，即使前面或后面有 failed/rejected
  const withRunning = makeDetail([
    {
      id: 's0-rev',
      key: 'reviewer',
      round: 0,
      status: 'completed',
      result: null,
      attempts: [
        {
          id: 'a0-rev',
          executionId: 'e1',
          attempt: 1,
          startedAt: '2026-11-24T00:01:00.000Z',
          endedAt: '2026-11-24T00:02:00.000Z',
          status: 'completed',
          result: {
            role: 'reviewer',
            result: { role: 'reviewer', approved: false },
          },
          error: null,
          commands: [],
        },
      ],
    },
    {
      id: 's1-bld',
      key: 'builder',
      round: 1,
      status: 'running',
      result: null,
      attempts: [
        {
          id: 'a1-bld-1',
          executionId: 'e1',
          attempt: 1,
          startedAt: '2026-11-24T00:03:00.000Z',
          endedAt: null,
          status: 'running',
          result: null,
          error: null,
          commands: [],
        },
      ],
    },
    {
      id: 's1-acc',
      key: 'acceptance',
      round: 1,
      status: 'running',
      result: null,
      attempts: [
        {
          id: 'a1-acc-1',
          executionId: 'e2',
          attempt: 1,
          startedAt: '2026-11-24T00:04:00.000Z',
          endedAt: null,
          status: 'running',
          result: null,
          error: null,
          commands: [],
        },
      ],
    },
  ]);

  assert.equal(domain.selectDefaultAttemptId(withRunning), 'a1-bld-1');

  const matrix = domain.buildStageMatrix(withRunning);
  assert.deepEqual(
    matrix.columns.map((c) => c.key),
    ['builder', 'reviewer', 'acceptance'],
  );
  assert.equal(matrix.rounds[0]?.cells.reviewer?.status, 'rejected');

  // 2. 无 running 时选最近一次 failed / interrupted / rejected
  const withMultipleProblems = makeDetail([
    {
      id: 's0-qual',
      key: 'quality',
      round: 0,
      status: 'completed',
      result: null,
      attempts: [
        {
          id: 'a0-qual-1',
          executionId: 'e1',
          attempt: 1,
          startedAt: '2026-11-24T00:01:00.000Z',
          endedAt: '2026-11-24T00:01:10.000Z',
          status: 'interrupted',
          result: null,
          error: 'killed',
          commands: [],
        },
        {
          id: 'a0-qual-2',
          executionId: 'e2',
          attempt: 2,
          startedAt: '2026-11-24T00:02:00.000Z',
          endedAt: '2026-11-24T00:02:10.000Z',
          status: 'completed',
          result: { passed: false, checks: [] },
          error: null,
          commands: [],
        },
      ],
    },
    {
      id: 's1-rev',
      key: 'reviewer',
      round: 1,
      status: 'completed',
      result: null,
      attempts: [
        {
          id: 'a1-rev-1',
          executionId: 'e2',
          attempt: 1,
          startedAt: '2026-11-24T00:03:00.000Z',
          endedAt: '2026-11-24T00:03:30.000Z',
          status: 'completed',
          result: {
            role: 'reviewer',
            result: { role: 'reviewer', approved: false },
          },
          error: null,
          commands: [],
        },
      ],
    },
    {
      id: 's1-bld',
      key: 'builder',
      round: 1,
      status: 'completed',
      result: null,
      attempts: [
        {
          id: 'a1-bld-1',
          executionId: 'e2',
          attempt: 1,
          startedAt: '2026-11-24T00:04:00.000Z',
          endedAt: '2026-11-24T00:04:10.000Z',
          status: 'completed',
          result: null,
          error: null,
          commands: [],
        },
      ],
    },
  ]);

  // a0-qual-2 是 failed, a1-rev-1 是 rejected 且时间更晚，即使 a1-bld-1 更新也应优先选 a1-rev-1
  assert.equal(domain.selectDefaultAttemptId(withMultipleProblems), 'a1-rev-1');

  const probMatrix = domain.buildStageMatrix(withMultipleProblems);
  assert.equal(probMatrix.rounds[0]?.cells.quality?.attemptCount, 2);
  assert.equal(probMatrix.rounds[0]?.cells.quality?.status, 'failed');

  // 3. 全部通过时选时间最新的尝试
  const allGood = makeDetail([
    {
      id: 's0-bld',
      key: 'builder',
      round: 0,
      status: 'completed',
      result: null,
      attempts: [
        {
          id: 'a0-bld',
          executionId: 'e1',
          attempt: 1,
          startedAt: '2026-11-24T00:01:00.000Z',
          endedAt: '2026-11-24T00:02:00.000Z',
          status: 'completed',
          result: null,
          error: null,
          commands: [],
        },
      ],
    },
    {
      id: 's0-qual',
      key: 'quality',
      round: 0,
      status: 'completed',
      result: null,
      attempts: [
        {
          id: 'a0-qual',
          executionId: 'e1',
          attempt: 1,
          startedAt: '2026-11-24T00:02:00.000Z',
          endedAt: '2026-11-24T00:02:10.000Z',
          status: 'completed',
          result: { passed: true, checks: [] },
          error: null,
          commands: [],
        },
      ],
    },
    {
      id: 's0-commit',
      key: 'implementation-commit',
      round: 0,
      status: 'completed',
      result: null,
      attempts: [
        {
          id: 'a0-commit',
          executionId: 'e1',
          attempt: 1,
          startedAt: '2026-11-24T00:02:11.000Z',
          endedAt: '2026-11-24T00:02:12.000Z',
          status: 'completed',
          result: { status: 'committed', files: [], commit: 'abc1234' },
          error: null,
          commands: [],
        },
      ],
    },
    {
      id: 's0-rev',
      key: 'reviewer',
      round: 0,
      status: 'completed',
      result: null,
      attempts: [
        {
          id: 'a0-rev',
          executionId: 'e1',
          attempt: 1,
          startedAt: '2026-11-24T00:03:00.000Z',
          endedAt: '2026-11-24T00:04:00.000Z',
          status: 'completed',
          result: {
            role: 'reviewer',
            result: { role: 'reviewer', approved: true },
          },
          error: null,
          commands: [],
        },
      ],
    },
  ]);

  assert.equal(domain.selectDefaultAttemptId(allGood), 'a0-rev');
  assert.deepEqual(
    domain.getRoundGateStages(allGood, 0).map((g) => [g.key, g.status]),
    [
      ['quality', 'passed'],
      ['implementation-commit', 'completed'],
      ['reviewer', 'approved'],
    ],
  );
  assert.equal(domain.selectDefaultAttemptId(makeDetail([])), null);
});

interface MergedEventItem {
  rowKey: string;
  id: number;
  latestEventId: number;
  kind: 'tool' | 'collaboration';
  phase: 'started' | 'completed';
  itemId: string | null;
  name: string;
  status: string | null;
  startedAt: string | null;
  completedAt: string | null;
  observedAt: string;
  durationMs: number | null;
  exitCode: number | null;
  failed: boolean;
  inputSummary: string | null;
  resultSummary: string | null;
  subagentAction: string | null;
  details: unknown;
  rawEvents: Array<{
    id: number;
    runId: string;
    stageId: string;
    executionId: string;
    phase: 'started' | 'completed';
    status: string | null;
    details: unknown;
  }>;
}

interface EventsModule extends MatrixModule {
  isEventFailed: (event: {
    status: string | null;
    details: unknown;
  }) => boolean;
  mergeEvents: (events: unknown[]) => MergedEventItem[];
  filterEvents: (
    items: MergedEventItem[],
    filter: 'all' | 'tool' | 'collaboration' | 'failed',
    q?: string,
  ) => {
    items: MergedEventItem[];
    counts: {
      all: number;
      tool: number;
      collaboration: number;
      failed: number;
    };
    firstFailedId: number | null;
  };
}

function isEventsModule(value: unknown): value is EventsModule {
  return (
    isRecord(value) &&
    hasFunctions(value, ['isEventFailed', 'mergeEvents', 'filterEvents']) &&
    isMatrixModule(value)
  );
}

await test('events.ts：tool 按 itemId 合并 started/completed、幂等去重、null 独立、协作事件与失败过滤计数', async () => {
  const domain = await loadPureDomainModule(
    'apps/web/src/domain/index.ts',
    isEventsModule,
  );

  const baseEvent = {
    runId: 'run-1',
    stageId: 's-1',
    stage: 'builder',
    round: 0,
    attemptId: 'att-1',
    attempt: 1,
    executionId: 'e-1',
    threadId: 'th-1',
    turnId: 'turn-1',
  };

  const merged = domain.mergeEvents([
    // 1. 进行中工具（仅有 started）
    {
      ...baseEvent,
      id: 1,
      kind: 'tool',
      phase: 'started',
      itemId: 'item-running',
      name: 'commandExecution',
      status: 'inProgress',
      observedAt: '2026-11-24T00:00:01.000Z',
      startedAt: '2026-11-24T00:00:01.000Z',
      completedAt: null,
      inputSummary: '/bin/zsh -lc "pnpm test"',
      resultSummary: null,
      details: { arguments: { cmd: 'pnpm test' } },
    },
    // 2. item-done：started -> 重复 started -> completed -> 重复 completed
    {
      ...baseEvent,
      id: 2,
      kind: 'tool',
      phase: 'started',
      itemId: 'item-done',
      name: 'commandExecution',
      status: 'inProgress',
      observedAt: '2026-11-24T00:00:02.000Z',
      startedAt: '2026-11-24T00:00:02.000Z',
      completedAt: null,
      inputSummary: 'npm run lint',
      resultSummary: null,
      details: { arguments: { cmd: 'npm run lint' } },
    },
    {
      ...baseEvent,
      id: 3,
      kind: 'tool',
      phase: 'started',
      itemId: 'item-done',
      name: 'commandExecution',
      status: 'inProgress',
      observedAt: '2026-11-24T00:00:02.500Z',
      startedAt: '2026-11-24T00:00:02.000Z',
      completedAt: null,
      inputSummary: 'npm run lint',
      resultSummary: null,
      details: { arguments: { cmd: 'npm run lint' } },
    },
    {
      ...baseEvent,
      id: 4,
      kind: 'tool',
      phase: 'completed',
      itemId: 'item-done',
      name: 'commandExecution',
      status: 'completed',
      observedAt: '2026-11-24T00:00:05.000Z',
      startedAt: null,
      completedAt: '2026-11-24T00:00:05.000Z',
      inputSummary: null,
      resultSummary: 'lint failed',
      details: { exitCode: 1 },
    },
    {
      ...baseEvent,
      id: 5,
      kind: 'tool',
      phase: 'completed',
      itemId: 'item-done',
      name: 'commandExecution',
      status: 'completed',
      observedAt: '2026-11-24T00:00:05.100Z',
      startedAt: null,
      completedAt: '2026-11-24T00:00:05.000Z',
      inputSummary: null,
      resultSummary: 'lint failed',
      details: { exitCode: 1 },
    },
    // 3. itemId 为 null 的两条 tool 保持独立
    {
      ...baseEvent,
      id: 6,
      kind: 'tool',
      phase: 'completed',
      itemId: null,
      name: 'fileChange',
      status: 'completed',
      observedAt: '2026-11-24T00:00:06.000Z',
      startedAt: '2026-11-24T00:00:06.000Z',
      completedAt: '2026-11-24T00:00:06.000Z',
      inputSummary: 'a.ts',
      resultSummary: 'ok',
      details: { exitCode: 0 },
    },
    {
      ...baseEvent,
      id: 7,
      kind: 'tool',
      phase: 'completed',
      itemId: null,
      name: 'fileChange',
      status: 'completed',
      observedAt: '2026-11-24T00:00:07.000Z',
      startedAt: '2026-11-24T00:00:07.000Z',
      completedAt: '2026-11-24T00:00:07.000Z',
      inputSummary: 'b.ts',
      resultSummary: 'ok',
      details: { exitCode: 0 },
    },
    // 4. collaboration 事件独立保留（即使 itemId 相同）
    {
      ...baseEvent,
      id: 8,
      kind: 'collaboration',
      phase: 'started',
      itemId: 'collab-1',
      name: 'spawn_agent',
      status: 'inProgress',
      observedAt: '2026-11-24T00:00:08.000Z',
      startedAt: '2026-11-24T00:00:08.000Z',
      completedAt: null,
      inputSummary: 'research auth',
      resultSummary: null,
      details: { action: 'spawn_agent' },
    },
    {
      ...baseEvent,
      id: 9,
      kind: 'collaboration',
      phase: 'completed',
      itemId: 'collab-1',
      name: 'wait',
      status: 'failed',
      observedAt: '2026-11-24T00:00:09.000Z',
      startedAt: '2026-11-24T00:00:08.000Z',
      completedAt: '2026-11-24T00:00:09.000Z',
      inputSummary: 'wait child',
      resultSummary: 'timeout',
      details: { action: 'wait' },
    },
  ]);

  assert.equal(merged.length, 6);
  const runningItem = merged.find((item) => item.itemId === 'item-running');
  assert.equal(runningItem?.phase, 'started');
  assert.equal(runningItem?.failed, false);

  const doneItem = merged.find((item) => item.itemId === 'item-done');
  assert.equal(doneItem?.phase, 'completed');
  assert.equal(doneItem?.startedAt, '2026-11-24T00:00:02.000Z');
  assert.equal(doneItem?.completedAt, '2026-11-24T00:00:05.000Z');
  assert.equal(doneItem?.durationMs, 3000);
  assert.equal(doneItem?.inputSummary, 'npm run lint');
  assert.equal(doneItem?.resultSummary, 'lint failed');
  assert.equal(doneItem?.exitCode, 1);
  assert.equal(doneItem?.failed, true);
  assert.ok(
    doneItem !== undefined &&
      typeof doneItem.details === 'object' &&
      doneItem.details !== null &&
      'arguments' in doneItem.details,
  );
  assert.deepEqual(doneItem.details.arguments, {
    cmd: 'npm run lint',
  });
  assert.equal(doneItem.rawEvents.length, 4);
  assert.deepEqual(
    doneItem.rawEvents.map((e) => [e.id, e.phase, e.status]),
    [
      [2, 'started', 'inProgress'],
      [3, 'started', 'inProgress'],
      [4, 'completed', 'completed'],
      [5, 'completed', 'completed'],
    ],
  );
  assert.equal(doneItem.rawEvents[0]?.runId, 'run-1');
  assert.equal(doneItem.rawEvents[0]?.stageId, 's-1');
  assert.equal(doneItem.rawEvents[0]?.executionId, 'e-1');
  assert.equal(runningItem?.rawEvents.length, 1);
  assert.equal(runningItem?.rawEvents[0]?.id, 1);

  const filteredAll = domain.filterEvents(merged, 'all', '');
  assert.deepEqual(filteredAll.counts, {
    all: 6,
    tool: 4,
    collaboration: 2,
    failed: 2,
  });
  assert.equal(filteredAll.firstFailedId, doneItem?.id);

  const filteredFailed = domain.filterEvents(merged, 'failed', 'timeout');
  assert.equal(filteredFailed.items.length, 1);
  assert.equal(filteredFailed.items[0]?.kind, 'collaboration');
  assert.equal(filteredFailed.items[0]?.subagentAction, 'wait');
});

interface LogsModule extends EventsModule {
  LOG_CHUNK_BYTES: number;
  LOG_BATCH_MAX_BYTES: number;
  deriveCommandExecutionStatus: (cmd: {
    endedAt: string | null;
    result: unknown;
  }) => 'running' | 'completed' | 'failed' | 'unknown';
  isProbeCommand: (cmd: { args: unknown }) => boolean;
  isCommandFailed: (cmd: {
    endedAt: string | null;
    result: unknown;
  }) => boolean;
  selectDefaultLogCommandId: (
    commands: Array<{
      id: string;
      args: unknown;
      endedAt: string | null;
      result: unknown;
    }>,
  ) => string | null;
  shouldSuggestStderr: (
    cmd: { endedAt: string | null; result: unknown } | null | undefined,
    stream: 'stdout' | 'stderr',
  ) => boolean;
  createInitialLogProgress: () => {
    offset: number;
    loadedBytes: number;
    eof: boolean;
    batchBytesLoaded: number;
    batchLimitReached: boolean;
  };
  nextLogBatchState: (params: {
    state: {
      offset: number;
      loadedBytes: number;
      eof: boolean;
      batchBytesLoaded: number;
      batchLimitReached: boolean;
    };
    chunk: { bytesRead: number; nextOffset: number };
    requestedLimit?: number;
    maxBatchBytes?: number;
  }) => {
    offset: number;
    loadedBytes: number;
    eof: boolean;
    batchBytesLoaded: number;
    batchLimitReached: boolean;
  };
  nextLogTailState: (
    state: {
      offset: number;
      loadedBytes: number;
      eof: boolean;
      batchBytesLoaded: number;
      batchLimitReached: boolean;
    },
    chunk: { bytesRead: number; nextOffset: number },
    requestedLimit?: number,
  ) => {
    offset: number;
    loadedBytes: number;
    eof: boolean;
    batchBytesLoaded: number;
    batchLimitReached: boolean;
  };
  canContinueBatchLoad: (state: {
    eof: boolean;
    batchBytesLoaded: number;
    batchLimitReached: boolean;
  }) => boolean;
  nextBatchChunkLimit: (params: {
    batchBytesLoaded: number;
    maxBatchBytes?: number;
    chunkBytes?: number;
  }) => number;
  resetLogBatchCounter: (state: {
    offset: number;
    loadedBytes: number;
    eof: boolean;
    batchBytesLoaded: number;
    batchLimitReached: boolean;
  }) => {
    offset: number;
    loadedBytes: number;
    eof: boolean;
    batchBytesLoaded: number;
    batchLimitReached: boolean;
  };
}

function isLogsModule(value: unknown): value is LogsModule {
  return (
    isRecord(value) &&
    typeof value.LOG_CHUNK_BYTES === 'number' &&
    typeof value.LOG_BATCH_MAX_BYTES === 'number' &&
    hasFunctions(value, [
      'deriveCommandExecutionStatus',
      'isProbeCommand',
      'isCommandFailed',
      'selectDefaultLogCommandId',
      'shouldSuggestStderr',
      'createInitialLogProgress',
      'nextLogBatchState',
      'nextLogTailState',
      'canContinueBatchLoad',
      'nextBatchChunkLimit',
      'resetLogBatchCounter',
    ]) &&
    isEventsModule(value)
  );
}

await test('logs.ts：跳过 --version 探针、ADR-0005 命令状态统一口径、64 KiB 分块与 2 MiB 批量上限守卫', async () => {
  const domain = await loadPureDomainModule(
    'apps/web/src/domain/index.ts',
    isLogsModule,
  );

  assert.equal(domain.LOG_CHUNK_BYTES, 65_536);
  assert.equal(domain.LOG_BATCH_MAX_BYTES, 2 * 1024 * 1024);

  const runningCmd = {
    id: 'cmd-running',
    args: ['exec'],
    endedAt: null,
    result: null,
  };
  const probeFailed = {
    id: 'cmd-probe',
    args: ['--version'],
    endedAt: '2026-11-24T00:00:01.000Z',
    result: { status: 'failed', exitCode: 1, signal: null, exitObserved: true },
  };
  const okCmd = {
    id: 'cmd-ok',
    args: ['build'],
    endedAt: '2026-11-24T00:00:02.000Z',
    result: { status: 'exited', exitCode: 0, exitObserved: true },
  };
  const failedCmd = {
    id: 'cmd-fail',
    args: ['test'],
    endedAt: '2026-11-24T00:00:03.000Z',
    result: { status: 'exited', exitCode: 1, signal: null, exitObserved: true },
  };
  const signaledCmd = {
    id: 'cmd-sig',
    args: ['test'],
    endedAt: '2026-11-24T00:00:04.000Z',
    result: {
      status: 'failed',
      exitCode: null,
      signal: 'SIGTERM',
      exitObserved: true,
    },
  };
  const unobservedZeroCmd = {
    id: 'cmd-unobserved-zero',
    args: ['legacy'],
    endedAt: '2026-11-24T00:00:05.000Z',
    result: {
      status: 'exited',
      exitCode: 0,
      signal: null,
      exitObserved: false,
    },
  };
  const legacyMissingObservedZeroCmd = {
    id: 'cmd-legacy-missing',
    args: ['legacy'],
    endedAt: '2026-11-24T00:00:06.000Z',
    result: {
      status: 'exited',
      exitCode: 0,
      signal: null,
    },
  };
  const legacyNullObservedCmd = {
    id: 'cmd-legacy-null',
    args: ['legacy'],
    endedAt: '2026-11-24T00:00:07.000Z',
    result: {
      status: 'exited',
      exitCode: 0,
      signal: null,
      exitObserved: null,
    },
  };
  const unobservedNonZeroCmd = {
    id: 'cmd-unobserved-nonzero',
    args: ['legacy'],
    endedAt: '2026-11-24T00:00:08.000Z',
    result: {
      status: 'failed',
      exitCode: 1,
      signal: null,
      error: 'killed before exit observed',
      exitObserved: false,
    },
  };
  const endedNullResultCmd = {
    id: 'cmd-null-result',
    args: ['legacy'],
    endedAt: '2026-11-24T00:00:09.000Z',
    result: null,
  };

  assert.equal(domain.deriveCommandExecutionStatus(runningCmd), 'running');
  assert.equal(domain.deriveCommandExecutionStatus(okCmd), 'completed');
  assert.equal(domain.deriveCommandExecutionStatus(failedCmd), 'failed');
  assert.equal(domain.deriveCommandExecutionStatus(signaledCmd), 'failed');
  assert.equal(
    domain.deriveCommandExecutionStatus(unobservedZeroCmd),
    'unknown',
  );
  assert.equal(
    domain.deriveCommandExecutionStatus(legacyMissingObservedZeroCmd),
    'unknown',
  );
  assert.equal(
    domain.deriveCommandExecutionStatus(legacyNullObservedCmd),
    'unknown',
  );
  assert.equal(
    domain.deriveCommandExecutionStatus(unobservedNonZeroCmd),
    'unknown',
  );
  assert.equal(
    domain.deriveCommandExecutionStatus(endedNullResultCmd),
    'unknown',
  );

  assert.equal(domain.isProbeCommand(probeFailed), true);
  assert.equal(domain.isProbeCommand(okCmd), false);
  assert.equal(domain.isCommandFailed(failedCmd), true);
  assert.equal(domain.isCommandFailed(signaledCmd), true);
  assert.equal(domain.isCommandFailed(okCmd), false);
  assert.equal(domain.isCommandFailed(runningCmd), false);
  assert.equal(domain.isCommandFailed(unobservedZeroCmd), false);
  assert.equal(domain.isCommandFailed(legacyMissingObservedZeroCmd), false);
  assert.equal(domain.isCommandFailed(legacyNullObservedCmd), false);
  assert.equal(domain.isCommandFailed(unobservedNonZeroCmd), false);
  assert.equal(domain.isCommandFailed(endedNullResultCmd), false);
  assert.equal(
    domain.selectDefaultLogCommandId([probeFailed, okCmd, failedCmd]),
    'cmd-fail',
  );
  assert.equal(
    domain.selectDefaultLogCommandId([probeFailed, okCmd]),
    'cmd-ok',
  );
  assert.equal(domain.selectDefaultLogCommandId([probeFailed]), 'cmd-probe');
  assert.equal(domain.selectDefaultLogCommandId([]), null);

  assert.equal(domain.shouldSuggestStderr(failedCmd, 'stdout'), true);
  assert.equal(domain.shouldSuggestStderr(signaledCmd, 'stdout'), true);
  assert.equal(domain.shouldSuggestStderr(failedCmd, 'stderr'), false);
  assert.equal(domain.shouldSuggestStderr(okCmd, 'stdout'), false);
  assert.equal(domain.shouldSuggestStderr(unobservedZeroCmd, 'stdout'), false);
  assert.equal(
    domain.shouldSuggestStderr(legacyMissingObservedZeroCmd, 'stdout'),
    false,
  );
  assert.equal(
    domain.shouldSuggestStderr(unobservedNonZeroCmd, 'stdout'),
    false,
  );

  // 2 MiB = 32 * 64 KiB
  let progress = domain.createInitialLogProgress();
  for (let i = 0; i < 32; i += 1) {
    assert.equal(domain.canContinueBatchLoad(progress), true);
    const limit = domain.nextBatchChunkLimit({
      batchBytesLoaded: progress.batchBytesLoaded,
    });
    assert.equal(limit, 65_536);
    progress = domain.nextLogBatchState({
      state: progress,
      chunk: { bytesRead: 65_536, nextOffset: (i + 1) * 65_536 },
      requestedLimit: limit,
    });
  }
  assert.equal(progress.loadedBytes, 2 * 1024 * 1024);
  assert.equal(progress.eof, false);
  assert.equal(progress.batchLimitReached, true);
  assert.equal(domain.canContinueBatchLoad(progress), false);
  assert.equal(
    domain.nextBatchChunkLimit({
      batchBytesLoaded: progress.batchBytesLoaded,
    }),
    0,
  );

  // 手动续读重置批量计数后，读到短块即判定 EOF
  progress = domain.resetLogBatchCounter(progress);
  assert.equal(domain.canContinueBatchLoad(progress), true);
  progress = domain.nextLogBatchState({
    state: progress,
    chunk: {
      bytesRead: 120,
      nextOffset: progress.offset + 120,
    },
  });
  assert.equal(progress.eof, true);
  assert.equal(domain.canContinueBatchLoad(progress), false);

  // Follow tail 不累加 batchBytesLoaded 也不触发 batchLimitReached
  let tailProgress = domain.createInitialLogProgress();
  for (let i = 0; i < 35; i += 1) {
    tailProgress = domain.nextLogTailState(
      tailProgress,
      { bytesRead: 65_536, nextOffset: (i + 1) * 65_536 },
      65_536,
    );
  }
  assert.equal(tailProgress.loadedBytes, 35 * 65_536);
  assert.equal(tailProgress.batchBytesLoaded, 0);
  assert.equal(tailProgress.batchLimitReached, false);
});

interface FiltersAndJsonModule extends LogsModule {
  buildPaginationMeta: (params: {
    page: number;
    pageSize: number;
    total: number;
  }) => {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    canPrevPage: boolean;
    canNextPage: boolean;
  };
  clampPage: (nextPage: number, totalPages: number) => number;
  filterRunsPage: (
    runs: unknown[],
    totalCount: number,
    filter: {
      status: string | null;
      acceptance: string | null;
      workflow: string | null;
      q: string;
    },
  ) => {
    runs: Array<{ id: string }>;
    matchedCount: number;
    pageCount: number;
    totalCount: number;
    hasActiveFilters: boolean;
  };
  extractWorkflowOptions: (runs: unknown[]) => string[];
  tokenizeJson: (text: string) => Array<{
    kind:
      | 'key'
      | 'string'
      | 'number'
      | 'boolean'
      | 'null'
      | 'punctuation'
      | 'whitespace';
    value: string;
  }>;
  tokenizeJsonLines: (text: string) => Array<{
    lineNumber: number;
    tokens: Array<{ kind: string; value: string }>;
  }>;
  extractTopLevelJsonEntries: (text: string) => Array<{
    key: string;
    startLine: number;
    endLine: number;
    valueKind: 'object' | 'array' | 'primitive';
    collapsible: boolean;
  }>;
}

function isFiltersAndJsonModule(value: unknown): value is FiltersAndJsonModule {
  return (
    isRecord(value) &&
    hasFunctions(value, [
      'buildPaginationMeta',
      'clampPage',
      'filterRunsPage',
      'extractWorkflowOptions',
      'tokenizeJson',
      'tokenizeJsonLines',
      'extractTopLevelJsonEntries',
    ]) &&
    isLogsModule(value)
  );
}

await test('filters.ts 与 json-tokens.ts：当前页筛选计数、工作流提取与只读 JSON 词法分词及顶层折叠索引', async () => {
  const domain = await loadPureDomainModule(
    'apps/web/src/domain/index.ts',
    isFiltersAndJsonModule,
  );

  const pageRuns = [
    {
      id: 'run-alpha',
      checkout: '/repo/shop ',
      project: 'Shop',
      workflow: 'build',
      request: { version: 2, text: 'Add checkout button' },
      specification: 'https://github.com/org/repo/issues/10',
      startedAt: '2026-11-24T00:00:00.000Z',
      endedAt: null,
      status: 'running',
      acceptance: 'unknown',
      error: null,
      usage: null,
      usageByAttempt: [],
      elapsedMs: 1000,
      stageProgress: {
        total: 5,
        completed: 1,
        running: 1,
        interrupted: 0,
        pending: 3,
      },
      recentTools: [],
    },
    {
      id: 'run-beta',
      checkout: '/repo/api',
      project: 'Api',
      workflow: 'plan-decompose',
      request: { version: 2, text: 'Refactor auth' },
      specification: null,
      startedAt: '2026-11-24T00:01:00.000Z',
      endedAt: '2026-11-24T00:02:00.000Z',
      status: 'interrupted',
      acceptance: 'failed',
      error: 'ProtectionViolation: protected file changed',
      usage: null,
      usageByAttempt: [],
      elapsedMs: 60_000,
      stageProgress: {
        total: 6,
        completed: 2,
        running: 0,
        interrupted: 1,
        pending: 3,
      },
      recentTools: [],
    },
    {
      id: 'run-gamma',
      checkout: '/repo/docs',
      project: null,
      workflow: 'scout',
      request: 'Investigate caching',
      specification: null,
      startedAt: '2026-11-24T00:03:00.000Z',
      endedAt: '2026-11-24T00:04:00.000Z',
      status: 'completed',
      acceptance: 'passed',
      error: null,
      usage: null,
      usageByAttempt: [],
      elapsedMs: 60_000,
      stageProgress: {
        total: 1,
        completed: 1,
        running: 0,
        interrupted: 0,
        pending: 0,
      },
      recentTools: [],
    },
  ];

  const unfiltered = domain.filterRunsPage(pageRuns, 120, {
    status: null,
    acceptance: null,
    workflow: null,
    q: '',
  });
  assert.equal(unfiltered.hasActiveFilters, false);
  assert.equal(unfiltered.matchedCount, 3);
  assert.equal(unfiltered.pageCount, 3);
  assert.equal(unfiltered.totalCount, 120);

  const byError = domain.filterRunsPage(pageRuns, 120, {
    status: 'interrupted',
    acceptance: 'failed',
    workflow: 'plan-decompose',
    q: 'ProtectionViolation',
  });
  assert.equal(byError.hasActiveFilters, true);
  assert.deepEqual(
    byError.runs.map((r) => r.id),
    ['run-beta'],
  );
  assert.equal(byError.matchedCount, 1);
  assert.equal(byError.pageCount, 3);
  assert.equal(byError.totalCount, 120);

  const bySpec = domain.filterRunsPage(pageRuns, 120, {
    status: null,
    acceptance: null,
    workflow: null,
    q: 'issues/10',
  });
  assert.deepEqual(
    bySpec.runs.map((r) => r.id),
    ['run-alpha'],
  );

  assert.deepEqual(domain.extractWorkflowOptions(pageRuns), [
    'scout',
    'plan-decompose',
    'build',
  ]);

  assert.deepEqual(
    domain.buildPaginationMeta({ page: 2, pageSize: 10, total: 25 }),
    {
      page: 2,
      pageSize: 10,
      total: 25,
      totalPages: 3,
      canPrevPage: true,
      canNextPage: true,
    },
  );
  assert.equal(domain.clampPage(99, 3), 3);
  assert.equal(domain.clampPage(0, 3), 1);

  // JSON 分词器测试
  const sampleJson = [
    '{',
    '  "runId": "run-1",',
    '  "count": -12.5e2,',
    '  "ok": true,',
    '  "note": null,',
    '  "escaped": "quote: \\"x\\" and 123",',
    '  "nested": {',
    '    "a": 1,',
    '    "b": [false, "two"]',
    '  }',
    '}',
  ].join('\n');
  const tokens = domain.tokenizeJson(sampleJson);
  assert.equal(
    tokens.map((t) => t.value).join(''),
    sampleJson,
    '分词结果拼接必须无损还原原文',
  );
  assert.ok(tokens.some((t) => t.kind === 'key' && t.value === '"runId"'));
  assert.ok(tokens.some((t) => t.kind === 'string' && t.value === '"run-1"'));
  assert.ok(tokens.some((t) => t.kind === 'number' && t.value === '-12.5e2'));
  assert.ok(tokens.some((t) => t.kind === 'boolean' && t.value === 'true'));
  assert.ok(tokens.some((t) => t.kind === 'null' && t.value === 'null'));
  assert.ok(
    tokens.some(
      (t) => t.kind === 'string' && t.value === '"quote: \\"x\\" and 123"',
    ),
  );

  const lines = domain.tokenizeJsonLines(sampleJson);
  assert.equal(lines.length, sampleJson.split('\n').length);

  const entries = domain.extractTopLevelJsonEntries(sampleJson);
  assert.deepEqual(
    entries.map((e) => [e.key, e.valueKind, e.collapsible]),
    [
      ['runId', 'primitive', false],
      ['count', 'primitive', false],
      ['ok', 'primitive', false],
      ['note', 'primitive', false],
      ['escaped', 'primitive', false],
      ['nested', 'object', true],
    ],
  );
  const nestedEntry = entries.find((e) => e.key === 'nested');
  assert.equal(nestedEntry?.startLine, 7);
  assert.equal(nestedEntry?.endLine, 10);
});
