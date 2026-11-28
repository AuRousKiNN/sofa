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

type CnFn = (
  ...inputs: readonly (string | false | null | undefined)[]
) => string;

type StatusPillComponent = React.FC<{
  readonly status?: string;
  readonly tone?: string;
  readonly label?: string;
  readonly size?: 'sm' | 'md';
}>;

type CopyButtonComponent = React.FC<{
  readonly text: string;
  readonly label?: string;
  readonly copiedLabel?: string;
  readonly ariaLabel?: string;
  readonly resetDelayMs?: number;
  readonly onCopied?: () => void;
}>;

type EmptyDiagnosticPanelComponent = React.FC<{
  readonly kind: string;
  readonly title?: string;
  readonly description?: string;
  readonly code?: string;
  readonly details?: readonly string[];
  readonly actions?: readonly (
    | {
        readonly kind: 'button';
        readonly label: string;
        readonly onClick: () => void;
        readonly variant?: 'primary' | 'secondary';
      }
    | {
        readonly kind: 'link';
        readonly label: string;
        readonly href: string;
        readonly variant?: 'primary' | 'secondary';
      }
  )[];
}>;

type MarkdownViewComponent = React.FC<{
  readonly content: string;
  readonly emptyText?: string;
}>;

type JsonViewerComponent = React.FC<{
  readonly value?: unknown;
  readonly collapsedKeys?: ReadonlySet<string>;
  readonly onToggleCollapseKey?: (key: string) => void;
  readonly onExpandAll?: () => void;
  readonly onCollapseAll?: () => void;
}>;

type CollapsibleCardComponent = React.FC<
  {
    readonly title: React.ReactNode;
    readonly subtitle?: React.ReactNode;
    readonly actions?: React.ReactNode;
    readonly children?: React.ReactNode;
  } & (
    | {
        readonly defaultOpen?: boolean;
        readonly open?: never;
        readonly onOpenChange?: (nextOpen: boolean) => void;
      }
    | {
        readonly open: boolean;
        readonly onOpenChange: (nextOpen: boolean) => void;
        readonly defaultOpen?: never;
      }
  )
>;

type ContextUsageBarComponent = React.FC<{
  readonly stats: {
    readonly lastTokens: number | null;
    readonly contextWindow: number | null;
    readonly contextPct: number | null;
    readonly threshold: 'normal' | 'warning' | 'danger' | null;
  };
  readonly compact?: boolean;
}>;

interface UiBarrelModule {
  readonly cn: CnFn;
  readonly isPlainLeftClick: (event: {
    button: number;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
  }) => boolean;
  readonly TONE_STYLE_MAP: Record<
    string,
    { readonly dot: string; readonly surface: string }
  >;
  readonly getToneDotClass: (tone: string) => string;
  readonly getToneSurfaceClasses: (tone: string, status?: string) => string;
  readonly StatusPill: StatusPillComponent;
  readonly CopyButton: CopyButtonComponent;
  readonly EmptyDiagnosticPanel: EmptyDiagnosticPanelComponent;
  readonly MarkdownView: MarkdownViewComponent;
  readonly JsonViewer: JsonViewerComponent;
  readonly CollapsibleCard: CollapsibleCardComponent;
  readonly ContextUsageBar: ContextUsageBarComponent;
}

function isCnModule(value: unknown): value is { readonly cn: CnFn } {
  return isRecord(value) && typeof value.cn === 'function';
}

function isStatusPillModule(
  value: unknown,
): value is { readonly StatusPill: StatusPillComponent } {
  return isRecord(value) && typeof value.StatusPill === 'function';
}

function isCopyButtonModule(
  value: unknown,
): value is { readonly CopyButton: CopyButtonComponent } {
  return isRecord(value) && typeof value.CopyButton === 'function';
}

function isEmptyDiagnosticPanelModule(
  value: unknown,
): value is { readonly EmptyDiagnosticPanel: EmptyDiagnosticPanelComponent } {
  return isRecord(value) && typeof value.EmptyDiagnosticPanel === 'function';
}

function isMarkdownViewModule(
  value: unknown,
): value is { readonly MarkdownView: MarkdownViewComponent } {
  return isRecord(value) && typeof value.MarkdownView === 'function';
}

function isJsonViewerModule(
  value: unknown,
): value is { readonly JsonViewer: JsonViewerComponent } {
  return isRecord(value) && typeof value.JsonViewer === 'function';
}

function isCollapsibleCardModule(
  value: unknown,
): value is { readonly CollapsibleCard: CollapsibleCardComponent } {
  return isRecord(value) && typeof value.CollapsibleCard === 'function';
}

function isUiBarrelModule(value: unknown): value is UiBarrelModule {
  return (
    isRecord(value) &&
    typeof value.cn === 'function' &&
    typeof value.isPlainLeftClick === 'function' &&
    isRecord(value.TONE_STYLE_MAP) &&
    typeof value.getToneDotClass === 'function' &&
    typeof value.getToneSurfaceClasses === 'function' &&
    typeof value.StatusPill === 'function' &&
    typeof value.CopyButton === 'function' &&
    typeof value.EmptyDiagnosticPanel === 'function' &&
    typeof value.MarkdownView === 'function' &&
    typeof value.JsonViewer === 'function' &&
    typeof value.CollapsibleCard === 'function' &&
    typeof value.ContextUsageBar === 'function'
  );
}

await test('theme.css declares Issue #34 Variant B Cool Alabaster & Slate Grid + Deep Teal light design tokens without dark mode', () => {
  const css = readFileSync(resolve('apps/web/src/styles/theme.css'), 'utf8');
  assert.match(css, /@import\s+['"]tailwindcss['"];/);
  assert.match(css, /@theme\s*\{/);
  for (const hex of [
    '#f6f8fa',
    '#ffffff',
    '#fbfcfd',
    '#eaeef2',
    '#d8dee4',
    '#d0d7de',
    '#8c959f',
    '#1f2328',
    '#57606a',
    '#656d76',
    '#afb8c1',
    '#0f766e',
    '#115e59',
    '#f0fdfa',
    '#5eead4',
    '#eff6ff',
    '#ddf4ff',
    '#93c5fd',
    '#0969da',
    '#f0fdf4',
    '#dafbe1',
    '#86efac',
    '#116329',
    '#1a7f37',
    '#fef2f2',
    '#ffebe9',
    '#fff5f5',
    '#fca5a5',
    '#ff8182',
    '#a40e26',
    '#cf222e',
    '#fffbeb',
    '#fff8c5',
    '#fcd34d',
    '#9a6700',
    '#bf8700',
  ]) {
    assert.ok(css.includes(hex), `expected token color ${hex} in theme.css`);
  }
  assert.doesNotMatch(css, /prefers-color-scheme:\s*dark/i);
  assert.match(css, /JetBrains Mono/);
  assert.match(css, /10\.5px/);
});

await test('cn merges truthy class names and ignores falsy values', async () => {
  const { cn } = await loadBundledModule({
    entryPoint: 'apps/web/src/ui/cn.ts',
    guard: isCnModule,
  });

  assert.equal(cn('px-2', 'py-1'), 'px-2 py-1');
  assert.equal(
    cn('px-2', false, null, undefined, '', '  ', 'py-1'),
    'px-2 py-1',
  );
  assert.equal(cn('  a  ', 'b'), 'a b');
  assert.equal(cn(), '');
});

await test('StatusPill renders domain status, tone, running pulse, interrupted and unknown states', async (t) => {
  const dom = mountReactDom(t);
  const { StatusPill } = await loadBundledModule({
    entryPoint: 'apps/web/src/ui/status-pill.tsx',
    externals: dom.externals,
    guard: isStatusPillModule,
  });

  dom.render(
    dom.createElement(
      'div',
      null,
      dom.createElement(StatusPill, { status: 'running' }),
      dom.createElement(StatusPill, { status: 'interrupted' }),
      dom.createElement(StatusPill, { status: 'unknown' }),
      dom.createElement(StatusPill, { status: 'failed' }),
      dom.createElement(StatusPill, {
        tone: 'success',
        label: '自定义通过',
      }),
    ),
  );

  const pills = dom.container.querySelectorAll('[data-status-pill="true"]');
  assert.equal(pills.length, 5);

  const running = pills[0];
  assert.ok(running);
  assert.equal(running.getAttribute('data-status'), 'running');
  assert.equal(running.getAttribute('data-tone'), 'info');
  assert.equal(running.textContent, '运行中');
  assert.ok(running.querySelector('[data-pulse="true"]'));

  const interrupted = pills[1];
  assert.ok(interrupted);
  assert.equal(interrupted.getAttribute('data-status'), 'interrupted');
  assert.equal(interrupted.getAttribute('data-tone'), 'warning');
  assert.equal(interrupted.textContent, '已中断');

  const unknown = pills[2];
  assert.ok(unknown);
  assert.equal(unknown.getAttribute('data-status'), 'unknown');
  assert.equal(unknown.getAttribute('data-tone'), 'neutral');
  assert.equal(unknown.textContent, '未知');

  const failed = pills[3];
  assert.ok(failed);
  assert.equal(failed.getAttribute('data-status'), 'failed');
  assert.equal(failed.getAttribute('data-tone'), 'danger');
  assert.equal(failed.textContent, '失败');

  const custom = pills[4];
  assert.ok(custom);
  assert.equal(custom.getAttribute('data-tone'), 'success');
  assert.equal(custom.textContent, '自定义通过');
});

await test('CopyButton copies text via clipboard API, shows brief feedback, and resets', async (t) => {
  const dom = mountReactDom(t);
  const { CopyButton } = await loadBundledModule({
    entryPoint: 'apps/web/src/ui/copy-button.tsx',
    externals: dom.externals,
    guard: isCopyButtonModule,
  });

  const copiedValues: string[] = [];
  let copiedCallbacks = 0;

  Object.defineProperty(dom.window.navigator, 'clipboard', {
    value: {
      writeText: (value: string) => {
        copiedValues.push(value);
        return Promise.resolve();
      },
    },
    configurable: true,
  });

  dom.render(
    dom.createElement(CopyButton, {
      text: 'abc1234',
      ariaLabel: '复制 SHA',
      resetDelayMs: 30,
      onCopied: () => {
        copiedCallbacks += 1;
      },
    }),
  );

  const button = dom.container.querySelector('button');
  assert.ok(button);
  assert.equal(button.getAttribute('type'), 'button');
  assert.equal(button.getAttribute('aria-label'), '复制 SHA');
  assert.match(button.textContent ?? '', /复制/);

  await dom.act(async () => {
    button.click();
    await Promise.resolve();
  });

  assert.deepEqual(copiedValues, ['abc1234']);
  assert.equal(copiedCallbacks, 1);
  assert.equal(button.getAttribute('data-copied'), 'true');
  assert.match(button.textContent ?? '', /已复制/);

  await dom.act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  assert.equal(button.getAttribute('data-copied'), 'false');
  assert.match(button.textContent ?? '', /复制/);
});

await test('EmptyDiagnosticPanel renders graded diagnostic states, details, and button/link actions', async (t) => {
  const dom = mountReactDom(t);
  const { EmptyDiagnosticPanel } = await loadBundledModule({
    entryPoint: 'apps/web/src/ui/empty-diagnostic-panel.tsx',
    externals: dom.externals,
    guard: isEmptyDiagnosticPanelModule,
  });

  let clicked = 0;

  dom.render(
    dom.createElement(
      'div',
      null,
      dom.createElement(EmptyDiagnosticPanel, {
        kind: 'history-unavailable',
        code: '503',
      }),
      dom.createElement(EmptyDiagnosticPanel, {
        kind: 'invalid-query',
        code: '400',
        details: ['pageSize 仅支持 10/25/50/100'],
        actions: [
          {
            kind: 'link',
            label: '重置为首页',
            href: '/',
            variant: 'primary',
          },
        ],
      }),
      dom.createElement(EmptyDiagnosticPanel, {
        kind: 'empty-filter',
        actions: [
          {
            kind: 'button',
            label: '重置筛选',
            onClick: () => {
              clicked += 1;
            },
          },
        ],
      }),
    ),
  );

  const panels = dom.container.querySelectorAll('[data-diagnostic-kind]');
  assert.equal(panels.length, 3);
  assert.match(panels[0]?.textContent ?? '', /运行数据库尚未就绪/);
  assert.match(panels[0]?.textContent ?? '', /503/);

  assert.match(panels[1]?.textContent ?? '', /查询参数无效/);
  assert.match(panels[1]?.textContent ?? '', /pageSize 仅支持 10\/25\/50\/100/);
  const resetLink = panels[1]?.querySelector('a[href="/"]');
  assert.ok(resetLink);
  assert.equal(resetLink.textContent, '重置为首页');

  assert.match(panels[2]?.textContent ?? '', /当前页筛选无匹配结果/);
  const resetBtn = panels[2]?.querySelector('button');
  assert.ok(resetBtn);
  dom.act(() => {
    resetBtn.click();
  });
  assert.equal(clicked, 1);
});

await test('MarkdownView renders GFM tables, blockquotes, code, safe links and blocks raw HTML', async (t) => {
  const dom = mountReactDom(t);
  const { MarkdownView } = await loadBundledModule({
    entryPoint: 'apps/web/src/ui/markdown-view.tsx',
    externals: dom.externals,
    guard: isMarkdownViewModule,
  });

  const md = [
    '# 审查结论',
    '',
    '> 关键引用说明',
    '',
    '| 维度 | 结论 |',
    '| --- | --- |',
    '| Standards | 通过 |',
    '',
    '查看 `apps/web/src/ui` 与 [规范](https://example.com/spec)',
    '',
    '<script>window.__xss = true</script>',
    '<img src="x" onerror="window.__xss = true" />',
  ].join('\n');

  dom.render(dom.createElement(MarkdownView, { content: md }));

  assert.ok(dom.container.querySelector('h1'));
  assert.ok(dom.container.querySelector('blockquote'));
  assert.ok(dom.container.querySelector('table'));
  assert.equal(dom.container.querySelectorAll('th').length, 2);
  assert.equal(dom.container.querySelectorAll('td').length, 2);
  assert.ok(dom.container.querySelector('code'));

  const link = dom.container.querySelector(
    'a[href="https://example.com/spec"]',
  );
  assert.ok(link);
  assert.equal(link.getAttribute('target'), '_blank');
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer');

  assert.equal(dom.container.querySelector('script'), null);
  assert.equal(dom.container.querySelector('img'), null);

  dom.render(
    dom.createElement(MarkdownView, {
      content: '   ',
      emptyText: '暂无报告内容',
    }),
  );
  assert.match(dom.container.textContent ?? '', /暂无报告内容/);
});

await test('JsonViewer renders tokenized JSON safely, supports top-level folding, jump pills, and controlled callbacks', async (t) => {
  const dom = mountReactDom(t);
  const { JsonViewer } = await loadBundledModule({
    entryPoint: 'apps/web/src/ui/json-viewer.tsx',
    externals: dom.externals,
    guard: isJsonViewerModule,
  });

  const sample = {
    status: 'passed',
    count: 42,
    ok: true,
    empty: null,
    payload: {
      html: '<script>alert(1)</script>',
      nested: [1, 2],
    },
  };

  dom.render(dom.createElement(JsonViewer, { value: sample }));

  assert.ok(dom.container.querySelector('[data-json-token="key"]'));
  assert.ok(dom.container.querySelector('[data-json-token="string"]'));
  assert.ok(dom.container.querySelector('[data-json-token="number"]'));
  assert.ok(dom.container.querySelector('[data-json-token="boolean"]'));
  assert.ok(dom.container.querySelector('[data-json-token="null"]'));
  assert.equal(dom.container.querySelector('script'), null);
  assert.match(dom.container.textContent ?? '', /<script>alert\(1\)<\/script>/);

  const collapseAllBtn = dom.container.querySelector(
    'button[data-json-action="collapse-all"]',
  );
  assert.ok(collapseAllBtn);
  dom.act(() => {
    collapseAllBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });
  assert.doesNotMatch(
    dom.container.textContent ?? '',
    /<script>alert\(1\)<\/script>/,
  );
  assert.ok(dom.container.querySelector('[data-json-collapsed="payload"]'));

  const jumpBtn = dom.container.querySelector(
    'button[data-json-jump="payload"]',
  );
  assert.ok(jumpBtn);
  dom.act(() => {
    jumpBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });
  assert.match(dom.container.textContent ?? '', /<script>alert\(1\)<\/script>/);

  const toggled: string[] = [];
  let expandedAll = 0;
  let collapsedAll = 0;
  dom.render(
    dom.createElement(JsonViewer, {
      value: sample,
      collapsedKeys: new Set(['payload']),
      onToggleCollapseKey: (key) => {
        toggled.push(key);
      },
      onExpandAll: () => {
        expandedAll += 1;
      },
      onCollapseAll: () => {
        collapsedAll += 1;
      },
    }),
  );

  assert.ok(dom.container.querySelector('[data-json-collapsed="payload"]'));
  const expandBtn = dom.container.querySelector(
    'button[data-json-action="expand-all"]',
  );
  assert.ok(expandBtn);
  dom.act(() => {
    expandBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });
  assert.equal(expandedAll, 1);

  const togglePayloadBtn = dom.container.querySelector(
    'button[data-json-toggle="payload"]',
  );
  assert.ok(togglePayloadBtn);
  dom.act(() => {
    togglePayloadBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });
  assert.deepEqual(toggled, ['payload']);
  assert.equal(collapsedAll, 0);
});

await test('CollapsibleCard renders semantic details/summary and supports uncontrolled and controlled modes', async (t) => {
  const dom = mountReactDom(t);
  const { CollapsibleCard } = await loadBundledModule({
    entryPoint: 'apps/web/src/ui/collapsible-card.tsx',
    externals: dom.externals,
    guard: isCollapsibleCardModule,
  });

  dom.render(
    dom.createElement(
      CollapsibleCard,
      { title: '角色指令', subtitle: '12 行', defaultOpen: false },
      dom.createElement('p', null, '详细内容'),
    ),
  );

  const details = dom.container.querySelector('details');
  const summary = dom.container.querySelector('summary');
  assert.ok(details);
  assert.ok(summary);
  assert.equal(details.hasAttribute('open'), false);
  assert.match(summary.textContent ?? '', /角色指令/);

  const changes: boolean[] = [];
  let actionClicks = 0;
  dom.render(
    dom.createElement(
      CollapsibleCard,
      {
        title: '审查报告',
        open: true,
        onOpenChange: (next) => {
          changes.push(next);
        },
        actions: dom.createElement(
          'button',
          {
            type: 'button',
            'data-card-action': 'true',
            onClick: () => {
              actionClicks += 1;
            },
          },
          '复制',
        ),
      },
      dom.createElement('p', null, '报告正文'),
    ),
  );

  const controlledDetails = dom.container.querySelector('details');
  const controlledSummary = dom.container.querySelector('summary');
  assert.ok(controlledDetails);
  assert.ok(controlledSummary);
  assert.equal(controlledDetails.hasAttribute('open'), true);

  const actionBtn = dom.container.querySelector(
    'button[data-card-action="true"]',
  );
  assert.ok(actionBtn);
  dom.act(() => {
    actionBtn.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );
  });
  assert.equal(actionClicks, 1);
  assert.deepEqual(changes, []);

  dom.act(() => {
    controlledSummary.click();
  });
  assert.deepEqual(changes, [false]);
});

await test('ContextUsageBar renders 3-threshold progress and explicit unknown fallback, and ui barrel exports all primitives cleanly', async (t) => {
  const dom = mountReactDom(t);
  const ui = await loadBundledModule({
    entryPoint: 'apps/web/src/ui/index.ts',
    externals: dom.externals,
    guard: isUiBarrelModule,
  });

  assert.equal(typeof ui.cn, 'function');
  assert.equal(typeof ui.isPlainLeftClick, 'function');
  assert.equal(
    ui.isPlainLeftClick({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    }),
    true,
  );
  assert.equal(
    ui.isPlainLeftClick({
      button: 1,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    }),
    false,
  );
  assert.equal(
    ui.isPlainLeftClick({
      button: 0,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    }),
    false,
  );

  // 通过 StatusPill 的语义属性（data-tone / data-status / 文本）验证五套语义色调与特殊状态区分
  const semanticTones = [
    'info',
    'success',
    'danger',
    'warning',
    'neutral',
  ] as const;
  assert.deepEqual(
    Object.keys(ui.TONE_STYLE_MAP).sort(),
    [...semanticTones].sort(),
  );
  dom.render(
    dom.createElement(
      'div',
      null,
      ...semanticTones.map((tone) =>
        dom.createElement(ui.StatusPill, {
          key: tone,
          tone,
          label: `tone:${tone}`,
        }),
      ),
      dom.createElement(ui.StatusPill, { status: 'interrupted' }),
      dom.createElement(ui.StatusPill, { status: 'unknown' }),
    ),
  );
  const barrelPills = [
    ...dom.container.querySelectorAll('[data-status-pill="true"]'),
  ];
  assert.equal(barrelPills.length, semanticTones.length + 2);
  for (const [index, tone] of semanticTones.entries()) {
    const pill = barrelPills[index];
    assert.ok(pill);
    assert.equal(pill.getAttribute('data-tone'), tone);
    assert.equal(pill.textContent, `tone:${tone}`);
  }
  const interruptedPill = barrelPills[semanticTones.length];
  assert.ok(interruptedPill);
  assert.equal(interruptedPill.getAttribute('data-status'), 'interrupted');
  assert.equal(interruptedPill.getAttribute('data-tone'), 'warning');
  const unknownPill = barrelPills[semanticTones.length + 1];
  assert.ok(unknownPill);
  assert.equal(unknownPill.getAttribute('data-status'), 'unknown');
  assert.equal(unknownPill.getAttribute('data-tone'), 'neutral');
  assert.equal(typeof ui.StatusPill, 'function');
  assert.equal(typeof ui.CopyButton, 'function');
  assert.equal(typeof ui.EmptyDiagnosticPanel, 'function');
  assert.equal(typeof ui.MarkdownView, 'function');
  assert.equal(typeof ui.JsonViewer, 'function');
  assert.equal(typeof ui.CollapsibleCard, 'function');
  assert.equal(typeof ui.ContextUsageBar, 'function');

  dom.render(
    dom.createElement(
      'div',
      null,
      dom.createElement(ui.ContextUsageBar, {
        stats: {
          lastTokens: 50_000,
          contextWindow: 200_000,
          contextPct: 25,
          threshold: 'normal',
        },
      }),
      dom.createElement(ui.ContextUsageBar, {
        stats: {
          lastTokens: 160_000,
          contextWindow: 200_000,
          contextPct: 80,
          threshold: 'warning',
        },
      }),
      dom.createElement(ui.ContextUsageBar, {
        stats: {
          lastTokens: 190_000,
          contextWindow: 200_000,
          contextPct: 95,
          threshold: 'danger',
        },
      }),
      dom.createElement(ui.ContextUsageBar, {
        stats: {
          lastTokens: null,
          contextWindow: null,
          contextPct: null,
          threshold: null,
        },
      }),
    ),
  );

  const bars = dom.container.querySelectorAll('[data-context-threshold]');
  assert.equal(bars.length, 4);
  assert.equal(bars[0]?.getAttribute('data-context-threshold'), 'normal');
  assert.match(bars[0]?.textContent ?? '', /25%/);
  assert.equal(bars[1]?.getAttribute('data-context-threshold'), 'warning');
  assert.match(bars[1]?.textContent ?? '', /80%/);
  assert.equal(bars[2]?.getAttribute('data-context-threshold'), 'danger');
  assert.match(bars[2]?.textContent ?? '', /95%/);
  assert.equal(bars[3]?.getAttribute('data-context-threshold'), 'unknown');
  assert.match(bars[3]?.textContent ?? '', /未知/);
});

await test('L3 ui sources contain no hardcoded hex colors, no dangerouslySetInnerHTML, and no upper-layer imports', () => {
  const uiFiles = [
    'apps/web/src/ui/cn.ts',
    'apps/web/src/ui/link-utils.ts',
    'apps/web/src/ui/tone-styles.ts',
    'apps/web/src/ui/status-pill.tsx',
    'apps/web/src/ui/copy-button.tsx',
    'apps/web/src/ui/empty-diagnostic-panel.tsx',
    'apps/web/src/ui/markdown-view.tsx',
    'apps/web/src/ui/json-viewer.tsx',
    'apps/web/src/ui/collapsible-card.tsx',
    'apps/web/src/ui/context-usage-bar.tsx',
    'apps/web/src/ui/index.ts',
  ];

  for (const relPath of uiFiles) {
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
      /from\s+['"]\.\.\/(router|state|features|pages|api)/,
      `forbidden upper-layer/api import found in ${relPath}`,
    );
  }
});
