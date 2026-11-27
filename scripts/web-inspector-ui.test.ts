import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import type * as React from 'react';
import {
  isRecord,
  loadBundledModule,
  mountReactDom,
} from './fixtures/web-test-harness.ts';

type InspectorTabId = 'output' | 'events' | 'model' | 'logs' | 'json';

interface TestCallbacks {
  readonly onToggleMatrixCollapsed: () => void;
  readonly onResetToDefaultAttempt: () => void;
  readonly onRetry: () => void;
  readonly onSelectAttempt: (attemptId: string) => void;
  readonly onSelectTab: (tab: InspectorTabId) => void;
  readonly output: {
    readonly onToggleReviewReport: (axis: 'standards' | 'spec') => void;
    readonly onToggleRetroReport: () => void;
    readonly onJumpToCommandLog: (commandId: string) => void;
    readonly onSelectGateAttempt: (attemptId: string) => void;
  };
  readonly events: {
    readonly onChangeFilter: (filter: string) => void;
    readonly onChangeQuery: (q: string) => void;
    readonly onToggleExpanded: (rowKey: string) => void;
    readonly onJumpToFirstFailed: () => void;
    readonly onResetFilters: () => void;
  };
  readonly model: {
    readonly onTogglePromptCollapsed: (id: string) => void;
    readonly onChangePromptViewMode: (id: string, mode: string) => void;
  };
  readonly logs: {
    readonly onSelectCommand: (commandId: string) => void;
    readonly onSelectStream: (stream: string) => void;
    readonly onLoadNextChunk: () => void;
    readonly onLoadToEnd: () => void;
    readonly onContinuePastLimit: () => void;
    readonly onToggleFollowTail: () => void;
    readonly onReload: () => void;
    readonly onToggleLineNumbers: () => void;
    readonly onToggleWrapLines: () => void;
  };
  readonly json: {
    readonly onToggleCollapseKey: (key: string) => void;
    readonly onExpandAll: () => void;
    readonly onCollapseAll: () => void;
  };
}

interface TestInspectorProps {
  readonly viewModel: Record<string, unknown>;
  readonly callbacks: TestCallbacks;
}

interface AttemptInspectorModule {
  readonly AttemptInspector: React.FC<TestInspectorProps>;
}

function isAttemptInspectorModule(
  value: unknown,
): value is AttemptInspectorModule {
  return isRecord(value) && typeof value.AttemptInspector === 'function';
}

async function loadInspectorModule(
  externals: ReadonlyMap<string, unknown>,
): Promise<AttemptInspectorModule> {
  return loadBundledModule({
    entryPoint: 'apps/web/src/features/attempt-inspector/index.ts',
    externals,
    guard: isAttemptInspectorModule,
    errorMessage: 'attempt-inspector 模块缺少 AttemptInspector 导出',
  });
}

function makeCallbacks(overrides?: Partial<TestCallbacks>): TestCallbacks {
  return {
    onToggleMatrixCollapsed: () => {},
    onResetToDefaultAttempt: () => {},
    onRetry: () => {},
    onSelectAttempt: () => {},
    onSelectTab: () => {},
    output: {
      onToggleReviewReport: () => {},
      onToggleRetroReport: () => {},
      onJumpToCommandLog: () => {},
      onSelectGateAttempt: () => {},
    },
    events: {
      onChangeFilter: () => {},
      onChangeQuery: () => {},
      onToggleExpanded: () => {},
      onJumpToFirstFailed: () => {},
      onResetFilters: () => {},
    },
    model: {
      onTogglePromptCollapsed: () => {},
      onChangePromptViewMode: () => {},
    },
    logs: {
      onSelectCommand: () => {},
      onSelectStream: () => {},
      onLoadNextChunk: () => {},
      onLoadToEnd: () => {},
      onContinuePastLimit: () => {},
      onToggleFollowTail: () => {},
      onReload: () => {},
      onToggleLineNumbers: () => {},
      onToggleWrapLines: () => {},
    },
    json: {
      onToggleCollapseKey: () => {},
      onExpandAll: () => {},
      onCollapseAll: () => {},
    },
    ...overrides,
  };
}

const ATTEMPT_1 = 'att_01';
const ATTEMPT_2 = 'att_02';
const EXEC_1 = 'exec_01';
const STAGE_1 = 'stage_01';
const CMD_1 = 'cmd_01';

function makeHeader(overrides?: Record<string, unknown>) {
  return {
    stageId: STAGE_1,
    stageKey: 'reviewer',
    stageLabel: '代码审查',
    stageKind: 'role',
    round: 2,
    executionId: EXEC_1,
    executionShortId: 'exec_01',
    executionAttempt: 1,
    attemptId: ATTEMPT_2,
    attemptShortId: 'att_02',
    attemptNumber: 2,
    status: 'rejected',
    statusTone: 'danger',
    statusLabel: '已拒绝',
    statusCategory: 'failed',
    startedAt: '2026-11-24T12:00:00.000Z',
    endedAt: '2026-11-24T12:01:30.000Z',
    elapsedMs: 90_000,
    elapsedLabel: '1m 30s',
    reviewBaseSha: 'abcdef1234567890abcdef1234567890abcdef12',
    reviewBaseShortSha: 'abcdef1',
    roleMeta: {
      agentMeta: {
        provider: 'openai',
        model: 'gpt-5.4',
        reasoningEffort: 'high',
        fast: false,
      },
      modelIcon: '/models/openai.png',
      totalTokens: 42_500,
      totalTokensLabel: '42.5K',
      contextWindowStats: {
        lastTokens: 160_000,
        contextWindow: 200_000,
        contextPct: 80,
        threshold: 'warning',
      },
      simulated: false,
    },
    siblingAttempts: [
      {
        attemptId: ATTEMPT_1,
        attemptNumber: 1,
        executionId: EXEC_1,
        executionAttempt: 1,
        status: 'interrupted',
        statusTone: 'warning',
        statusLabel: '已中断',
        active: false,
        label: '#1 · E1 · 已中断',
      },
      {
        attemptId: ATTEMPT_2,
        attemptNumber: 2,
        executionId: EXEC_1,
        executionAttempt: 1,
        status: 'rejected',
        statusTone: 'danger',
        statusLabel: '已拒绝',
        active: true,
        label: '#2 · E1 · 已拒绝',
      },
    ],
    ...overrides,
  };
}

function makeTabs(activeTab: InspectorTabId = 'output') {
  return [
    {
      id: 'output',
      label: '产出与证据',
      count: null,
      hasFailure: true,
      disabled: false,
      active: activeTab === 'output',
    },
    {
      id: 'events',
      label: '事件流',
      count: 6,
      hasFailure: true,
      disabled: false,
      active: activeTab === 'events',
    },
    {
      id: 'model',
      label: '模型与提示词',
      count: null,
      hasFailure: false,
      disabled: false,
      active: activeTab === 'model',
    },
    {
      id: 'logs',
      label: '命令日志',
      count: 0,
      hasFailure: false,
      disabled: true,
      active: activeTab === 'logs',
    },
    {
      id: 'json',
      label: '原始 JSON',
      count: null,
      hasFailure: false,
      disabled: false,
      active: activeTab === 'json',
    },
  ];
}

function makeReadyViewModel(overrides?: {
  readonly activeTab?: InspectorTabId;
  readonly matrixCollapsed?: boolean;
  readonly header?: Record<string, unknown>;
  readonly errorBanner?: Record<string, unknown> | null;
  readonly tabs?: readonly Record<string, unknown>[];
  readonly output?: Record<string, unknown>;
  readonly events?: Record<string, unknown>;
  readonly model?: Record<string, unknown> | null;
  readonly logs?: Record<string, unknown>;
  readonly json?: Record<string, unknown>;
}): Record<string, unknown> {
  const activeTab = overrides?.activeTab ?? 'output';
  return {
    state: 'ready',
    attemptId: ATTEMPT_2,
    matrixCollapsed: overrides?.matrixCollapsed ?? false,
    refreshing: false,
    header: overrides?.header ?? makeHeader(),
    errorBanner:
      overrides?.errorBanner !== undefined
        ? overrides.errorBanner
        : {
            attemptError: 'Reviewer exited with blocking findings',
            cleanupErrors: ['Failed to remove stale worktree lock'],
            copyText:
              '尝试错误:\nReviewer exited with blocking findings\n\n清理错误:\nFailed to remove stale worktree lock',
          },
    tabs: overrides?.tabs ?? makeTabs(activeTab),
    activeTab,
    output: overrides?.output ?? {
      kind: 'unknown-result',
      isEmpty: false,
      entries: [{ key: 'note', valuePreview: 'ok' }],
      gateStages: [],
    },
    events: overrides?.events ?? {
      items: [],
      totalMergedCount: 0,
      counts: { all: 0, tool: 0, collaboration: 0, failed: 0 },
      filter: 'all',
      q: '',
      firstFailedId: null,
      firstFailedRowKey: null,
      highlightedRowKey: null,
      expandedKeys: new Set(),
    },
    model: overrides?.model ?? null,
    logs: overrides?.logs ?? {
      commands: [],
      selectedCommandId: null,
      stream: 'stdout',
      suggestStderr: false,
      text: '',
      offset: 0,
      bytesRead: 0,
      eof: true,
      chunkSize: 65_536,
      batchLoadedBytes: 0,
      batchMaxBytes: 2 * 1024 * 1024,
      hitBatchLimit: false,
      followTail: false,
      canFollowTail: false,
      showLineNumbers: true,
      wrapLines: false,
      loading: false,
      error: null,
    },
    json: overrides?.json ?? {
      formatted: '{\n  "ok": true\n}',
      lines: [
        { lineNumber: 1, tokens: [{ kind: 'punctuation', value: '{' }] },
        {
          lineNumber: 2,
          tokens: [
            { kind: 'whitespace', value: '  ' },
            { kind: 'key', value: '"ok"' },
            { kind: 'punctuation', value: ': ' },
            { kind: 'boolean', value: 'true' },
          ],
        },
        { lineNumber: 3, tokens: [{ kind: 'punctuation', value: '}' }] },
      ],
      topLevelEntries: [
        {
          key: 'ok',
          startLine: 2,
          endLine: 2,
          valueKind: 'primitive',
          collapsible: false,
        },
      ],
      collapsedKeys: new Set(),
    },
  };
}

await test('AttemptInspector renders 404 missing-attempt state with reset button and matrix toggle', async (t) => {
  const dom = mountReactDom(t);
  const { AttemptInspector } = await loadInspectorModule(dom.externals);

  let resetCalls = 0;
  let toggleCalls = 0;

  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: {
        state: 'not-found',
        attemptId: ATTEMPT_2,
        matrixCollapsed: false,
        message: '阶段尝试 att_02 不存在或已被清理',
        canResetToDefault: true,
      },
      callbacks: makeCallbacks({
        onResetToDefaultAttempt: () => {
          resetCalls += 1;
        },
        onToggleMatrixCollapsed: () => {
          toggleCalls += 1;
        },
      }),
    }),
  );

  const panel = dom.container.querySelector(
    '[data-testid="attempt-inspector"]',
  );
  assert.ok(panel, 'expected attempt-inspector container');
  assert.match(panel.textContent ?? '', /404/);
  assert.match(panel.textContent ?? '', /阶段尝试 att_02 不存在或已被清理/);

  const resetBtn = [...panel.querySelectorAll('button')].find((btn) =>
    btn.textContent?.includes('回到默认尝试'),
  );
  assert.ok(resetBtn, 'expected 回到默认尝试 button');
  dom.act(() => {
    resetBtn.click();
  });
  assert.equal(resetCalls, 1);

  const matrixToggle = [...panel.querySelectorAll('button')].find((btn) =>
    btn.textContent?.includes('收起矩阵'),
  );
  assert.ok(matrixToggle, 'expected matrix toggle button');
  dom.act(() => {
    matrixToggle.click();
  });
  assert.equal(toggleCalls, 1);
});

await test('AttemptInspector renders fixed header, role meta, sibling switcher, pinned error banner, and 5 semantic tabs', async (t) => {
  const dom = mountReactDom(t);
  const { AttemptInspector } = await loadInspectorModule(dom.externals);

  const selectedAttempts: string[] = [];
  const selectedTabs: string[] = [];

  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel(),
      callbacks: makeCallbacks({
        onSelectAttempt: (id) => {
          selectedAttempts.push(id);
        },
        onSelectTab: (tab) => {
          selectedTabs.push(tab);
        },
      }),
    }),
  );

  const panel = dom.container.querySelector(
    '[data-testid="attempt-inspector"]',
  );
  assert.ok(panel);
  assert.equal(panel.tagName, 'SECTION');
  assert.equal(panel.getAttribute('aria-label'), '阶段尝试检验器');

  const headerRegion = panel.querySelector(
    '[data-testid="inspector-sticky-header"]',
  );
  assert.ok(headerRegion, 'expected unified header + banner + tabs region');
  const headerEl = headerRegion.querySelector('header');
  const tablistInsideHeader = headerRegion.querySelector('[role="tablist"]');
  const tabpanel = panel.querySelector('[role="tabpanel"]');
  assert.ok(headerEl, 'expected semantic <header> inside inspector header');
  assert.ok(
    tablistInsideHeader,
    'expected role="tablist" inside inspector header region',
  );
  assert.ok(tabpanel, 'expected role="tabpanel" for active tab content');
  assert.equal(
    headerEl.parentElement,
    headerRegion,
    'expected <header> to be direct child of inspector header region',
  );
  assert.equal(
    tablistInsideHeader.parentElement,
    headerRegion,
    'expected tablist to be direct child of inspector header region',
  );
  assert.ok(
    Boolean(
      headerRegion.compareDocumentPosition(tabpanel) &
      dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    ),
    'expected tabpanel to follow header + tabs region',
  );
  const text = panel.textContent ?? '';
  assert.match(text, /R2/);
  assert.match(text, /代码审查/);
  assert.match(text, /1m 30s/);
  assert.match(text, /abcdef1/);
  assert.match(text, /gpt-5\.4/);
  assert.match(text, /openai/);
  assert.match(text, /high/);
  assert.match(text, /42\.5K/);
  assert.match(text, /80%/);

  // Sibling attempt switcher
  const siblingBtn = [...panel.querySelectorAll('button')].find((btn) =>
    btn.textContent?.includes('#1 · E1 · 已中断'),
  );
  assert.ok(siblingBtn, 'expected sibling attempt pill');
  dom.act(() => {
    siblingBtn.click();
  });
  assert.deepEqual(selectedAttempts, [ATTEMPT_1]);

  // Pinned error banner: 紧贴摘要头下方、位于 Tab 栏紧上方
  const errorAlert = headerRegion.querySelector('[role="alert"]');
  assert.ok(errorAlert, 'expected pinned error banner with role="alert"');
  assert.equal(
    errorAlert.parentElement,
    headerRegion,
    'expected pinned error banner to share header region with header and tabs',
  );
  assert.equal(
    headerEl.nextElementSibling,
    errorAlert,
    'expected pinned error banner immediately below InspectorHeader',
  );
  assert.equal(
    errorAlert.nextElementSibling,
    tablistInsideHeader,
    'expected InspectorTabs immediately below pinned error banner',
  );
  assert.match(
    errorAlert.textContent ?? '',
    /Reviewer exited with blocking findings/,
  );
  assert.match(
    errorAlert.textContent ?? '',
    /Failed to remove stale worktree lock/,
  );

  // 5 semantic tabs
  const tablist = panel.querySelector('[role="tablist"]');
  assert.ok(tablist, 'expected role="tablist"');
  const tabs = [...panel.querySelectorAll('[role="tab"]')];
  assert.equal(tabs.length, 5);
  assert.equal(tabs[0]?.getAttribute('aria-selected'), 'true');
  assert.match(tabs[0]?.textContent ?? '', /产出与证据/);
  assert.match(tabs[1]?.textContent ?? '', /事件流/);
  assert.match(tabs[1]?.textContent ?? '', /6/);
  assert.equal(tabs[3]?.hasAttribute('disabled'), true);

  dom.act(() => {
    tabs[1]?.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });
  assert.deepEqual(selectedTabs, ['events']);
});

await test('OutputTabView renders reviewer dual-axis findings, builder protection violations, quality jump-to-log, and gate correlation strip', async (t) => {
  const dom = mountReactDom(t);
  const { AttemptInspector } = await loadInspectorModule(dom.externals);

  const toggledAxes: ('standards' | 'spec')[] = [];
  const selectedGates: string[] = [];
  const jumpedCommands: string[] = [];
  const selectedTabs: string[] = [];

  // 1. Reviewer + gate stages
  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'output',
        output: {
          kind: 'reviewer',
          approved: false,
          statusTone: 'danger',
          statusLabel: '已拒绝',
          summary: '发现 1 项阻塞规范问题',
          standards: {
            key: 'standards',
            label: 'Standards',
            summary: '存在硬编码色值',
            report: '## Standards 详细报告\n\n请改用 Design Tokens。',
            findings: [
              {
                finding: '禁止在组件中硬编码 hex 颜色',
                evidence: ['apps/web/src/foo.tsx:12'],
                blocking: true,
              },
            ],
            blockingCount: 1,
            reportExpanded: false,
          },
          spec: {
            key: 'spec',
            label: 'Spec',
            summary: '符合规格',
            report: '## Spec 报告\n\n全部通过。',
            findings: [],
            blockingCount: 0,
            reportExpanded: false,
          },
          gateStages: [
            {
              stageId: STAGE_1,
              key: 'quality',
              label: '质量检查',
              round: 2,
              status: 'passed',
              statusTone: 'success',
              statusLabel: '已通过',
              targetAttemptId: ATTEMPT_1,
              attemptCount: 1,
              isCurrentStage: false,
            },
            {
              stageId: STAGE_1,
              key: 'reviewer',
              label: '代码审查',
              round: 2,
              status: 'rejected',
              statusTone: 'danger',
              statusLabel: '已拒绝',
              targetAttemptId: ATTEMPT_2,
              attemptCount: 2,
              isCurrentStage: true,
            },
          ],
        },
      }),
      callbacks: makeCallbacks({
        output: {
          onToggleReviewReport: (axis) => {
            toggledAxes.push(axis);
          },
          onToggleRetroReport: () => {},
          onJumpToCommandLog: (id) => {
            jumpedCommands.push(id);
          },
          onSelectGateAttempt: (id) => {
            selectedGates.push(id);
          },
        },
      }),
    }),
  );

  const panelText = dom.container.textContent ?? '';
  assert.match(panelText, /发现 1 项阻塞规范问题/);
  assert.match(panelText, /禁止在组件中硬编码 hex 颜色/);
  assert.match(panelText, /apps\/web\/src\/foo\.tsx:12/);

  // Toggle Standards report (default collapsed)
  const detailsEls = dom.container.querySelectorAll('details');
  assert.equal(detailsEls.length, 2);
  assert.equal(detailsEls[0]?.hasAttribute('open'), false);
  const firstSummary = detailsEls[0]?.querySelector('summary');
  assert.ok(firstSummary);
  dom.act(() => {
    firstSummary.click();
  });
  assert.deepEqual(toggledAxes, ['standards']);

  // Click gate correlation strip item
  const qualityGateBtn = [...dom.container.querySelectorAll('button')].find(
    (btn) => btn.textContent?.includes('质量检查'),
  );
  assert.ok(qualityGateBtn, 'expected gate correlation button for quality');
  dom.act(() => {
    qualityGateBtn.click();
  });
  assert.deepEqual(selectedGates, [ATTEMPT_1]);

  // Reviewer axis with empty report string does not render empty collapsible card
  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'output',
        output: {
          kind: 'reviewer',
          approved: true,
          statusTone: 'success',
          statusLabel: '批准',
          summary: '历史记录无 report',
          standards: {
            key: 'standards',
            label: 'Standards',
            summary: 'ok',
            report: '',
            findings: [],
            blockingCount: 0,
            reportExpanded: false,
          },
          spec: {
            key: 'spec',
            label: 'Spec',
            summary: 'ok',
            report: '## Spec Report',
            findings: [],
            blockingCount: 0,
            reportExpanded: false,
          },
          gateStages: [],
        },
      }),
      callbacks: makeCallbacks(),
    }),
  );
  assert.equal(
    dom.container.querySelectorAll('details').length,
    1,
    'expected empty reviewer axis report not to render collapsible card',
  );

  // 2. Builder with protection violation
  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'output',
        output: {
          kind: 'builder',
          summary: '完成核心视图开发',
          commitMessage: 'feat(web): add inspector views',
          scopeExtensions: ['补充辅助类型'],
          remainingIssues: ['待集成真实页面'],
          protectionChecked: true,
          hasViolations: true,
          violations: [
            {
              path: 'src/protected.ts',
              changedPaths: ['src/protected.ts'],
              restored: true,
              error: null,
            },
          ],
          gateStages: [],
        },
      }),
      callbacks: makeCallbacks(),
    }),
  );
  assert.match(dom.container.textContent ?? '', /完成核心视图开发/);
  assert.match(dom.container.textContent ?? '', /src\/protected\.ts/);
  assert.match(dom.container.textContent ?? '', /已恢复/);

  // 3. Quality checks with incomplete observation marker & jump-to-log
  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'output',
        output: {
          kind: 'quality',
          passed: false,
          statusTone: 'danger',
          statusLabel: '失败',
          evidence: 'lint failed',
          simulated: false,
          checks: [
            {
              name: 'pnpm run lint',
              passed: false,
              status: 'failed',
              statusTone: 'danger',
              statusLabel: '失败',
              exitCode: 1,
              exitObserved: true,
              outputComplete: false,
              error: '1 warning exceeded max-warnings',
              commandId: CMD_1,
            },
          ],
          gateStages: [],
        },
      }),
      callbacks: makeCallbacks({
        output: {
          onToggleReviewReport: () => {},
          onToggleRetroReport: () => {},
          onJumpToCommandLog: (id) => {
            jumpedCommands.push(id);
          },
          onSelectGateAttempt: () => {},
        },
      }),
    }),
  );
  assert.match(dom.container.textContent ?? '', /pnpm run lint/);
  assert.match(dom.container.textContent ?? '', /输出不完整/);
  const jumpLogBtn = [...dom.container.querySelectorAll('button')].find((btn) =>
    btn.textContent?.includes('查看命令日志'),
  );
  assert.ok(jumpLogBtn, 'expected jump to command log button');
  dom.act(() => {
    jumpLogBtn.click();
  });
  assert.deepEqual(jumpedCommands, [CMD_1]);

  // 4. Running-empty state guides to events/logs
  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'output',
        output: {
          kind: 'running-empty',
          canNavigateToEvents: true,
          canNavigateToLogs: true,
          gateStages: [],
        },
      }),
      callbacks: makeCallbacks({
        onSelectTab: (tab) => {
          selectedTabs.push(tab);
        },
      }),
    }),
  );
  const goEventsBtn = [...dom.container.querySelectorAll('button')].find(
    (btn) => btn.textContent?.includes('查看事件流'),
  );
  assert.ok(goEventsBtn);
  dom.act(() => {
    goEventsBtn.click();
  });
  assert.deepEqual(selectedTabs, ['events']);

  // 4b. Running-empty with canNavigateToEvents: false hides the disabled events guide button
  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'output',
        output: {
          kind: 'running-empty',
          canNavigateToEvents: false,
          canNavigateToLogs: true,
          gateStages: [],
        },
      }),
      callbacks: makeCallbacks(),
    }),
  );
  const hiddenEventsBtn = [...dom.container.querySelectorAll('button')].find(
    (btn) => btn.textContent?.includes('查看事件流'),
  );
  assert.equal(
    hiddenEventsBtn,
    undefined,
    'expected no events guide button when canNavigateToEvents is false',
  );
});

await test('EventsTabView renders merged running/failed rows, filter pills, keyword search, jump-to-first-failed, and accordion details', async (t) => {
  const dom = mountReactDom(t);
  const { AttemptInspector } = await loadInspectorModule(dom.externals);

  const changedFilters: string[] = [];
  const changedQueries: string[] = [];
  const toggledRows: string[] = [];
  let jumpedFailed = 0;

  const scrollIntoViewCalls: Array<{
    rowKey: string | null;
    options: unknown;
  }> = [];
  const originalScrollIntoViewDesc = Object.getOwnPropertyDescriptor(
    dom.window.HTMLElement.prototype,
    'scrollIntoView',
  );
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value(
      this: { getAttribute(name: string): string | null },
      options?: unknown,
    ) {
      scrollIntoViewCalls.push({
        rowKey: this.getAttribute('data-event-row'),
        options,
      });
    },
  });
  t.after(() => {
    if (originalScrollIntoViewDesc) {
      Object.defineProperty(
        dom.window.HTMLElement.prototype,
        'scrollIntoView',
        originalScrollIntoViewDesc,
      );
    } else {
      Reflect.deleteProperty(
        dom.window.HTMLElement.prototype,
        'scrollIntoView',
      );
    }
  });

  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'events',
        events: {
          items: [
            {
              rowKey: 'tool:item_running',
              id: 1,
              latestEventId: 1,
              attemptId: ATTEMPT_2,
              stage: 'reviewer',
              round: 2,
              attempt: 2,
              itemId: 'item_running',
              kind: 'tool',
              name: 'commandExecution',
              phase: 'started',
              status: 'in_progress',
              threadId: null,
              turnId: null,
              observedAt: '2026-11-24T12:00:01.000Z',
              startedAt: '2026-11-24T12:00:01.000Z',
              completedAt: null,
              durationMs: null,
              inputSummary: 'pnpm run test',
              resultSummary: null,
              subagentAction: null,
              details: { command: 'pnpm run test' },
              exitCode: null,
              failed: false,
              statusTone: 'info',
              badgeText: 'cmd',
              previewText: 'pnpm run test',
              durationLabel: '12:00:01',
              observedTimeLabel: '12:00:01',
              expanded: false,
              formattedArguments: '{"command":"pnpm run test"}',
              rawJson: '{"id":1}',
            },
            {
              rowKey: 'tool:item_failed',
              id: 2,
              latestEventId: 3,
              attemptId: ATTEMPT_2,
              stage: 'reviewer',
              round: 2,
              attempt: 2,
              itemId: 'item_failed',
              kind: 'tool',
              name: 'commandExecution',
              phase: 'completed',
              status: 'failed',
              threadId: null,
              turnId: null,
              observedAt: '2026-11-24T12:00:05.000Z',
              startedAt: '2026-11-24T12:00:02.000Z',
              completedAt: '2026-11-24T12:00:05.000Z',
              durationMs: 3000,
              inputSummary: 'pnpm run lint',
              resultSummary: 'ESLint found 2 errors',
              subagentAction: null,
              details: { command: 'pnpm run lint', exitCode: 2 },
              exitCode: 2,
              failed: true,
              statusTone: 'danger',
              badgeText: 'exit 2',
              previewText: 'pnpm run lint',
              durationLabel: '3.0s',
              observedTimeLabel: '12:00:05',
              expanded: true,
              formattedArguments: '{"command":"pnpm run lint"}',
              rawJson: '{"id":2,"exitCode":2}',
            },
          ],
          totalMergedCount: 2,
          counts: { all: 2, tool: 2, collaboration: 0, failed: 1 },
          filter: 'all',
          q: '',
          firstFailedId: 2,
          firstFailedRowKey: 'tool:item_failed',
          highlightedRowKey: 'tool:item_failed',
          expandedKeys: new Set(['tool:item_failed']),
        },
      }),
      callbacks: makeCallbacks({
        events: {
          onChangeFilter: (f) => {
            changedFilters.push(f);
          },
          onChangeQuery: (q) => {
            changedQueries.push(q);
          },
          onToggleExpanded: (k) => {
            toggledRows.push(k);
          },
          onJumpToFirstFailed: () => {
            jumpedFailed += 1;
          },
          onResetFilters: () => {},
        },
      }),
    }),
  );

  // Filter pill click
  const failedFilterBtn = [...dom.container.querySelectorAll('button')].find(
    (btn) => btn.textContent?.includes('仅失败'),
  );
  assert.ok(failedFilterBtn);
  dom.act(() => {
    failedFilterBtn.click();
  });
  assert.deepEqual(changedFilters, ['failed']);

  // Jump to first failed
  const jumpBtn = [...dom.container.querySelectorAll('button')].find((btn) =>
    btn.textContent?.includes('跳至首个失败'),
  );
  assert.ok(jumpBtn);
  dom.act(() => {
    jumpBtn.click();
  });
  assert.equal(jumpedFailed, 1);
  assert.equal(
    scrollIntoViewCalls.some(
      (call) =>
        call.rowKey === 'tool:item_failed' &&
        isRecord(call.options) &&
        call.options.behavior === 'smooth' &&
        call.options.block === 'nearest',
    ),
    true,
    'expected highlighted failed event row to call scrollIntoView({ behavior: "smooth", block: "nearest" })',
  );

  // Running pulse & failed row badge + expanded details
  const runningRow = dom.container.querySelector(
    '[data-event-row="tool:item_running"]',
  );
  assert.ok(runningRow);
  assert.ok(runningRow.querySelector('[data-pulse="true"]'));

  const failedRow = dom.container.querySelector(
    '[data-event-row="tool:item_failed"]',
  );
  assert.ok(failedRow);
  assert.equal(failedRow.getAttribute('data-event-failed'), 'true');
  assert.match(failedRow.textContent ?? '', /exit 2/);
  assert.match(failedRow.textContent ?? '', /ESLint found 2 errors/);

  // Toggle row accordion
  const runningTrigger = runningRow.querySelector('button');
  assert.ok(runningTrigger);
  dom.act(() => {
    runningTrigger.click();
  });
  assert.deepEqual(toggledRows, ['tool:item_running']);
  assert.equal(changedQueries.length, 0);
});

await test('ModelTabView renders actual vs settings diff highlight, 5-row token breakdown, and collapsible prompt cards with view mode toggle', async (t) => {
  const dom = mountReactDom(t);
  const { AttemptInspector } = await loadInspectorModule(dom.externals);

  const toggledPrompts: string[] = [];
  const modeChanges: string[] = [];

  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'model',
        model: {
          runtimeMeta: {
            executable: 'codex',
            version: '0.42.0',
            threadId: 'thread_xyz',
            simulated: false,
          },
          comparisonRows: [
            {
              key: 'model',
              label: '模型 (model)',
              actualValue: 'gpt-5.4',
              actualDisplay: 'gpt-5.4',
              settingsValue: 'gpt-5.3',
              settingsDisplay: 'gpt-5.3',
              differs: true,
            },
            {
              key: 'provider',
              label: '提供方 (provider)',
              actualValue: 'openai',
              actualDisplay: 'openai',
              settingsValue: 'openai',
              settingsDisplay: 'openai',
              differs: false,
            },
          ],
          tokenRows: [
            { key: 'input', label: 'input', value: 12_000, formatted: '12.0K' },
            {
              key: 'cachedInput',
              label: 'cached input',
              value: 6_000,
              formatted: '6.0K',
            },
            { key: 'output', label: 'output', value: 3_000, formatted: '3.0K' },
            {
              key: 'thinking',
              label: 'thinking',
              value: 1_500,
              formatted: '1.5K',
            },
            { key: 'total', label: 'total', value: 15_000, formatted: '15.0K' },
          ],
          cacheHitPct: 50,
          simulated: false,
          contextWindow: {
            lastTokens: 190_000,
            contextWindow: 200_000,
            contextPct: 95,
            threshold: 'danger',
          },
          lastTokensLabel: '190.0K',
          contextWindowLabel: '200.0K',
          prompts: [
            {
              id: 'input',
              title: '实际输入（input）',
              content: '# 任务说明\n\n请实现组件。',
              charCount: 14,
              lineCount: 3,
              collapsed: false,
              viewMode: 'text',
            },
            {
              id: 'instructions',
              title: '角色指令（instructions）',
              content: '严格遵循 TDD。',
              charCount: 9,
              lineCount: 1,
              collapsed: true,
              viewMode: 'markdown',
            },
          ],
        },
      }),
      callbacks: makeCallbacks({
        model: {
          onTogglePromptCollapsed: (id) => {
            toggledPrompts.push(id);
          },
          onChangePromptViewMode: (id, mode) => {
            modeChanges.push(`${id}:${mode}`);
          },
        },
      }),
    }),
  );

  const diffRows = dom.container.querySelectorAll('[data-differs="true"]');
  assert.equal(diffRows.length, 1);
  assert.match(diffRows[0]?.textContent ?? '', /gpt-5\.4/);
  assert.match(diffRows[0]?.textContent ?? '', /gpt-5\.3/);

  const text = dom.container.textContent ?? '';
  assert.match(text, /cached input/);
  assert.match(text, /15\.0K/);
  assert.match(text, /95%/);
  assert.match(text, /14 字符 · 3 行/);

  // Verify initial open/collapsed state of prompt cards
  const detailsEls = dom.container.querySelectorAll('details');
  assert.equal(detailsEls.length, 2);
  assert.equal(detailsEls[0]?.hasAttribute('open'), true);
  assert.equal(detailsEls[1]?.hasAttribute('open'), false);

  // Switch input prompt to Markdown (cancelable click inside summary)
  const mdButtons = [...dom.container.querySelectorAll('button')].filter(
    (btn) => btn.textContent?.trim() === 'Markdown',
  );
  assert.ok(mdButtons.length >= 1);
  dom.act(() => {
    mdButtons[0]?.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
  assert.deepEqual(modeChanges, ['input:markdown']);

  // Toggle instructions prompt card
  const secondSummary = detailsEls[1]?.querySelector('summary');
  assert.ok(secondSummary);
  dom.act(() => {
    secondSummary.click();
  });
  assert.deepEqual(toggledPrompts, ['instructions']);
});

await test('CommandLogsTabView renders command selector, stderr nudge, chunk/batch-limit controls, and persistent byte offset/EOF', async (t) => {
  const dom = mountReactDom(t);
  const { AttemptInspector } = await loadInspectorModule(dom.externals);

  const actions: string[] = [];

  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'logs',
        logs: {
          commands: [
            {
              id: CMD_1,
              label: 'pnpm run lint',
              name: 'lint',
              commandLine: 'pnpm run lint',
              exitCode: 1,
              durationMs: 4200,
              durationLabel: '4.2s',
              status: 'failed',
              statusTone: 'danger',
              statusLabel: '失败',
              failed: true,
              isProbe: false,
            },
            {
              id: 'cmd_running',
              label: 'codex exec',
              name: 'codex',
              commandLine: 'codex exec',
              exitCode: null,
              durationMs: null,
              durationLabel: '未知',
              status: 'running',
              statusTone: 'info',
              statusLabel: '运行中',
              failed: false,
              isProbe: false,
            },
            {
              id: 'cmd_unknown',
              label: 'legacy cmd',
              name: 'legacy',
              commandLine: 'sh -c true',
              exitCode: null,
              durationMs: 100,
              durationLabel: '100ms',
              status: 'unknown',
              statusTone: 'neutral',
              statusLabel: '未知',
              failed: false,
              isProbe: false,
            },
          ],
          selectedCommandId: CMD_1,
          stream: 'stdout',
          suggestStderr: true,
          text: 'line 1\nline 2',
          offset: 2_097_152,
          bytesRead: 65_536,
          eof: false,
          chunkSize: 65_536,
          batchLoadedBytes: 2_097_152,
          batchMaxBytes: 2_097_152,
          hitBatchLimit: true,
          followTail: false,
          canFollowTail: true,
          showLineNumbers: true,
          wrapLines: false,
          loading: false,
          error: null,
        },
      }),
      callbacks: makeCallbacks({
        logs: {
          onSelectCommand: (id) => {
            actions.push(`cmd:${id}`);
          },
          onSelectStream: (s) => {
            actions.push(`stream:${s}`);
          },
          onLoadNextChunk: () => {
            actions.push('next');
          },
          onLoadToEnd: () => {
            actions.push('end');
          },
          onContinuePastLimit: () => {
            actions.push('continue');
          },
          onToggleFollowTail: () => {
            actions.push('follow');
          },
          onReload: () => {
            actions.push('reload');
          },
          onToggleLineNumbers: () => {
            actions.push('lines');
          },
          onToggleWrapLines: () => {
            actions.push('wrap');
          },
        },
      }),
    }),
  );

  const viewer = dom.container.querySelector(
    '[data-testid="command-logs-viewer"]',
  );
  assert.ok(viewer, 'expected data-testid="command-logs-viewer"');
  const text = viewer.textContent ?? '';
  assert.match(text, /pnpm run lint/);
  assert.match(text, /codex exec · 运行中/);
  assert.match(text, /legacy cmd · 未知/);
  assert.match(text, /stderr/);
  assert.match(text, /2 MiB/);
  assert.match(text, /2097152|2\.0 MiB|2048 KiB/);
  assert.match(text, /line 1/);
  assert.match(text, /line 2/);

  const clickByLabel = (label: string) => {
    const btn = [...viewer.querySelectorAll('button')].find((el) =>
      el.textContent?.includes(label),
    );
    assert.ok(btn, `expected button containing "${label}"`);
    dom.act(() => {
      btn.click();
    });
  };

  clickByLabel('切换至 stderr');
  clickByLabel('加载下一段');
  clickByLabel('加载至末尾');
  clickByLabel('继续加载');
  clickByLabel('Follow tail');
  clickByLabel('重载');
  clickByLabel('行号');
  clickByLabel('自动换行');

  assert.deepEqual(actions, [
    'stream:stderr',
    'next',
    'end',
    'continue',
    'follow',
    'reload',
    'lines',
    'wrap',
  ]);

  // Follow tail auto-scrolls log container to bottom when new text/offset arrives
  const scrollContainer = viewer.querySelector(
    '[data-testid="command-logs-scroll-container"]',
  );
  assert.ok(scrollContainer, 'expected command-logs-scroll-container');
  Object.defineProperty(scrollContainer, 'scrollHeight', {
    configurable: true,
    value: 960,
  });
  scrollContainer.scrollTop = 0;

  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'logs',
        logs: {
          commands: [
            {
              id: CMD_1,
              label: 'pnpm run lint',
              name: 'lint',
              commandLine: 'pnpm run lint',
              exitCode: 1,
              durationMs: 4200,
              durationLabel: '4.2s',
              status: 'failed',
              statusTone: 'danger',
              statusLabel: '失败',
              failed: true,
              isProbe: false,
            },
            {
              id: 'cmd_running',
              label: 'codex exec',
              name: 'codex',
              commandLine: 'codex exec',
              exitCode: null,
              durationMs: null,
              durationLabel: '未知',
              status: 'running',
              statusTone: 'info',
              statusLabel: '运行中',
              failed: false,
              isProbe: false,
            },
            {
              id: 'cmd_unknown',
              label: 'legacy cmd',
              name: 'legacy',
              commandLine: 'sh -c true',
              exitCode: null,
              durationMs: 100,
              durationLabel: '100ms',
              status: 'unknown',
              statusTone: 'neutral',
              statusLabel: '未知',
              failed: false,
              isProbe: false,
            },
          ],
          selectedCommandId: CMD_1,
          stream: 'stdout',
          suggestStderr: true,
          text: 'line 1\nline 2\nline 3',
          offset: 2_097_200,
          bytesRead: 48,
          eof: false,
          chunkSize: 65_536,
          batchLoadedBytes: 2_097_200,
          batchMaxBytes: 2_097_152,
          hitBatchLimit: false,
          followTail: true,
          canFollowTail: true,
          showLineNumbers: true,
          wrapLines: false,
          loading: false,
          error: null,
        },
      }),
      callbacks: makeCallbacks(),
    }),
  );

  assert.equal(
    scrollContainer.scrollTop,
    960,
    'expected followTail to auto-scroll container to scrollHeight',
  );

  // Running & unknown command status pills show explicit 运行中 (info) and 未知 (neutral) instead of 完成
  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'logs',
        logs: {
          commands: [
            {
              id: 'cmd_running',
              label: 'codex exec',
              name: 'codex',
              commandLine: 'codex exec',
              exitCode: null,
              durationMs: null,
              durationLabel: '未知',
              status: 'running',
              statusTone: 'info',
              statusLabel: '运行中',
              failed: false,
              isProbe: false,
            },
          ],
          selectedCommandId: 'cmd_running',
          stream: 'stdout',
          suggestStderr: false,
          text: '',
          offset: 0,
          bytesRead: 0,
          eof: false,
          chunkSize: 65_536,
          batchLoadedBytes: 0,
          batchMaxBytes: 2_097_152,
          hitBatchLimit: false,
          followTail: false,
          canFollowTail: true,
          showLineNumbers: true,
          wrapLines: false,
          loading: false,
          error: null,
        },
      }),
      callbacks: makeCallbacks(),
    }),
  );
  const runningViewerText =
    dom.container.querySelector('[data-testid="command-logs-viewer"]')
      ?.textContent ?? '';
  assert.match(runningViewerText, /运行中/);
  assert.doesNotMatch(runningViewerText, /完成/);
});

await test('RawJsonTabView reuses JsonViewer and forwards controlled collapse callbacks', async (t) => {
  const dom = mountReactDom(t);
  const { AttemptInspector } = await loadInspectorModule(dom.externals);

  let expandCalls = 0;
  let collapseCalls = 0;
  const toggledKeys: string[] = [];

  dom.render(
    dom.createElement(AttemptInspector, {
      viewModel: makeReadyViewModel({
        activeTab: 'json',
        json: {
          formatted: '{\n  "meta": {\n    "a": 1\n  }\n}',
          lines: [
            { lineNumber: 1, tokens: [{ kind: 'punctuation', value: '{' }] },
            {
              lineNumber: 2,
              tokens: [
                { kind: 'whitespace', value: '  ' },
                { kind: 'key', value: '"meta"' },
                { kind: 'punctuation', value: ': {' },
              ],
            },
            {
              lineNumber: 3,
              tokens: [
                { kind: 'whitespace', value: '    ' },
                { kind: 'key', value: '"a"' },
                { kind: 'punctuation', value: ': ' },
                { kind: 'number', value: '1' },
              ],
            },
            {
              lineNumber: 4,
              tokens: [
                { kind: 'whitespace', value: '  ' },
                { kind: 'punctuation', value: '}' },
              ],
            },
            { lineNumber: 5, tokens: [{ kind: 'punctuation', value: '}' }] },
          ],
          topLevelEntries: [
            {
              key: 'meta',
              startLine: 2,
              endLine: 4,
              valueKind: 'object',
              collapsible: true,
            },
          ],
          collapsedKeys: new Set(['meta']),
        },
      }),
      callbacks: makeCallbacks({
        json: {
          onToggleCollapseKey: (key) => {
            toggledKeys.push(key);
          },
          onExpandAll: () => {
            expandCalls += 1;
          },
          onCollapseAll: () => {
            collapseCalls += 1;
          },
        },
      }),
    }),
  );

  assert.ok(dom.container.querySelector('[data-json-collapsed="meta"]'));
  const expandBtn = dom.container.querySelector(
    'button[data-json-action="expand-all"]',
  );
  assert.ok(expandBtn);
  dom.act(() => {
    expandBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });
  assert.equal(expandCalls, 1);
  assert.equal(collapseCalls, 0);
  assert.deepEqual(toggledKeys, []);
});

await test('Attempt Inspector pure view files contain no hardcoded hex colors, no dangerouslySetInnerHTML, and no forbidden imports', () => {
  const viewFiles = [
    'apps/web/src/features/attempt-inspector/attempt-inspector.tsx',
    'apps/web/src/features/attempt-inspector/inspector-header.tsx',
    'apps/web/src/features/attempt-inspector/inspector-tabs.tsx',
    'apps/web/src/features/attempt-inspector/output-tab.tsx',
    'apps/web/src/features/attempt-inspector/output-role-cards.tsx',
    'apps/web/src/features/attempt-inspector/output-program-cards.tsx',
    'apps/web/src/features/attempt-inspector/events-tab.tsx',
    'apps/web/src/features/attempt-inspector/model-tab.tsx',
    'apps/web/src/features/attempt-inspector/command-logs-tab.tsx',
    'apps/web/src/features/attempt-inspector/raw-json-tab.tsx',
  ];

  for (const relPath of viewFiles) {
    const source = readFileSync(resolve(relPath), 'utf8');
    assert.doesNotMatch(
      source,
      /#[0-9a-fA-F]{3,8}\b/,
      `hardcoded hex color found in ${relPath}`,
    );
    assert.doesNotMatch(
      source,
      /dangerouslySetInnerHTML/,
      `dangerouslySetInnerHTML found in ${relPath}`,
    );
    assert.doesNotMatch(
      source,
      /from\s+['"]\.\.\/\.\.\/(state|router|pages)/,
      `forbidden state/router/pages import found in ${relPath}`,
    );
    assert.doesNotMatch(
      source,
      /from\s+['"]\.\.\/(shell|run-index|run-detail)/,
      `forbidden cross-feature import found in ${relPath}`,
    );
    assert.doesNotMatch(
      source,
      /\bfetch\s*\(/,
      `direct fetch call found in ${relPath}`,
    );
  }
});
