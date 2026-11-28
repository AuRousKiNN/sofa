import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  ALLOWED_EXTERNAL_DEPENDENCIES,
  checkFrontend,
} from './frontend-architecture.ts';
import { assertAllowedDependenciesConsistency } from './fixtures/web-app.ts';

function createTempFrontend(
  t: { after(fn: () => void): void },
  files: Record<string, string>,
): string {
  const root = mkdtempSync(join(tmpdir(), 'sofa-frontend-arch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(root, 'apps/web/src', relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, 'utf8');
  }
  return root;
}

await test('checkFrontend 允许合法五层单向依赖、白名单外部依赖与 domain 仅类型导入 api', (t) => {
  const root = createTempFrontend(t, {
    'styles/theme.css': '@import "tailwindcss";\n',
    'api/schemas.ts': `import { z } from 'zod';\nexport type Run = { id: string };\nexport const schema = z.string();\n`,
    'api/index.ts': `export type { Run } from './schemas';\nexport { schema } from './schemas';\n`,
    'domain/format.ts': `import type { Run } from '../api';\nexport function formatRun(run: Run) { return run.id; }\n`,
    'domain/index.ts': `export { formatRun } from './format';\n`,
    'router/index.ts': `import { formatRun } from '../domain';\nexport const routeHelper = formatRun;\n`,
    'state/index.ts': `import { routeHelper } from '../router';\nexport const stateHelper = routeHelper;\n`,
    'ui/index.tsx': `import Markdown from 'react-markdown';\nimport remarkGfm from 'remark-gfm';\nimport { Check } from 'lucide-react';\nimport { formatRun } from '../domain';\nexport const Badge = () => ({ Markdown, remarkGfm, Check, formatRun });\n`,
    'features/shell/use-shell.ts': `import { stateHelper } from '../../state';\nexport const useShell = () => stateHelper;\n`,
    'features/shell/shell-view.tsx': `import type { Run } from '../../api';\nimport { Badge } from '../../ui';\nexport const ShellView = (props: { readonly run?: Run }) => ({ Badge, props });\n`,
    'features/shell/index.ts': `export { ShellView } from './shell-view';\nexport { useShell } from './use-shell';\n`,
    'pages/index.tsx': `import { ShellView } from '../features/shell';\nexport const HomePage = () => <ShellView />;\n`,
    'app.tsx': `import { HomePage } from './pages';\nexport const App = () => <HomePage />;\n`,
    'main.tsx': `import '@fontsource-variable/jetbrains-mono';\nimport './styles/theme.css';\nimport { createRoot } from 'react-dom/client';\nimport { App } from './app';\nexport { createRoot, App };\n`,
  });

  const diagnostics = checkFrontend(root);
  assert.deepEqual(diagnostics, []);
});

await test('checkFrontend 拦截未声明外部依赖、越界相对导入与循环依赖', (t) => {
  const root = createTempFrontend(t, {
    'api/a.ts': `import fs from 'node:fs';\nimport { b } from './b';\nexport const a = () => [fs, b];\n`,
    'api/b.ts': `import { a } from './a';\nimport { forbidden } from 'forbidden-browser-package';\nexport const b = () => [a, forbidden];\n`,
    'api/escape.ts': `import { something } from '../../../../src/index';\nexport const escaped = something;\n`,
  });

  const diagnostics = checkFrontend(root);
  const codes = diagnostics.map((d) => d.code);
  assert.ok(codes.includes('frontend-boundary'));
  assert.ok(codes.includes('frontend-cycle'));
  assert.ok(
    diagnostics.some(
      (d) => d.code === 'frontend-boundary' && d.message.includes('node:fs'),
    ),
  );
  assert.ok(
    diagnostics.some(
      (d) =>
        d.code === 'frontend-boundary' &&
        d.message.includes('forbidden-browser-package'),
    ),
  );
  assert.ok(
    diagnostics.some(
      (d) =>
        d.code === 'frontend-boundary' &&
        d.message.includes('../../../../src/index'),
    ),
  );
});

await test('checkFrontend 拦截分层逆向导入、跨特性域横向导入与绕过特性域入口导入', (t) => {
  const root = createTempFrontend(t, {
    'api/index.ts': `export const fetchData = () => null;\n`,
    'domain/bad.ts': `import { fetchData } from '../api';\nexport const bad = fetchData;\n`,
    'ui/bad.tsx': `import { stateVal } from '../state';\nexport const BadUi = () => stateVal;\n`,
    'state/index.ts': `export const stateVal = 1;\n`,
    'features/alpha/internal.ts': `export const secret = 42;\n`,
    'features/alpha/index.ts': `export { secret } from './internal';\n`,
    'features/beta/bad.ts': `import { secret } from '../alpha';\nexport const leak = secret;\n`,
    'pages/bad.tsx': `import { secret } from '../features/alpha/internal';\nexport const BadPage = () => secret;\n`,
    'misc/helper.ts': `export const helper = 1;\n`,
    'pages/unknown-layer.tsx': `import { helper } from '../misc/helper';\nexport const UnknownLayerPage = () => helper;\n`,
  });

  const diagnostics = checkFrontend(root);
  const layerDiagnostics = diagnostics.filter(
    (d) => d.code === 'frontend-layer',
  );
  assert.equal(layerDiagnostics.length, 5);
  assert.ok(
    layerDiagnostics.some((d) => d.file.endsWith('domain/bad.ts')),
    '应拦截 domain 值导入 api',
  );
  assert.ok(
    layerDiagnostics.some((d) => d.file.endsWith('ui/bad.tsx')),
    '应拦截 ui 导入 state',
  );
  assert.ok(
    layerDiagnostics.some((d) => d.file.endsWith('features/beta/bad.ts')),
    '应拦截跨特性域横向导入',
  );
  assert.ok(
    layerDiagnostics.some((d) => d.file.endsWith('pages/bad.tsx')),
    '应拦截绕过特性域 index.ts 入口的深层导入',
  );
  assert.ok(
    layerDiagnostics.some((d) => d.file.endsWith('pages/unknown-layer.tsx')),
    '应拦截导入未登记分层目录',
  );
});

await test('checkFrontend 拦截 domain 嵌套目录的外部依赖、DOM 全局引用与 .tsx 文件，同时放行纯领域代码', (t) => {
  const root = createTempFrontend(t, {
    'api/schemas.ts': `export type RunSummary = { id: string; document: string };\n`,
    'api/index.ts': `export type { RunSummary } from './schemas';\n`,
    'domain/nested/pure.ts': [
      `import type { RunSummary } from '../../api';`,
      `export interface SafeShape {`,
      `  readonly document: string;`,
      `  readonly node: Node | null;`,
      `}`,
      `export type ElementRef = Element | null;`,
      `export function formatSafe(run: RunSummary, location: string): { document: string; location: string } {`,
      `  const history = run.id;`,
      `  return { document: run.document, location: \`\${location}:\${history}\` };`,
      `}`,
      ``,
    ].join('\n'),
    'domain/nested/impure.ts': [
      `import { useState } from 'react';`,
      `export function readDom() {`,
      `  const title = document.title;`,
      `  const win = globalThis.window;`,
      `  return { useState, title, win };`,
      `}`,
      ``,
    ].join('\n'),
    'domain/nested/view.tsx': `export const View = () => <div />;\n`,
  });

  const diagnostics = checkFrontend(root);
  const pureDiagnostics = diagnostics.filter((d) =>
    d.file.endsWith('domain/nested/pure.ts'),
  );
  assert.deepEqual(
    pureDiagnostics,
    [],
    '正常 domain 嵌套代码（含 import type 自 api、属性访问、字面量 key、类型注解与局部变量）应完全放行',
  );

  const impureDiagnostics = diagnostics.filter((d) =>
    d.file.endsWith('domain/nested/impure.ts'),
  );
  assert.ok(
    impureDiagnostics.some(
      (d) => d.code === 'frontend-layer' && d.message.includes('react'),
    ),
    '应拦截 domain 嵌套目录导入 react',
  );
  assert.ok(
    impureDiagnostics.some(
      (d) => d.code === 'frontend-layer' && d.message.includes('document'),
    ),
    '应拦截 domain 嵌套目录读取 document.title',
  );
  assert.ok(
    impureDiagnostics.some(
      (d) =>
        d.code === 'frontend-layer' && d.message.includes('globalThis.window'),
    ),
    '应拦截 domain 嵌套目录读取 globalThis.window',
  );

  assert.ok(
    diagnostics.some(
      (d) =>
        d.code === 'frontend-layer' &&
        d.file.endsWith('domain/nested/view.tsx') &&
        d.message.includes('.tsx'),
    ),
    '应拦截 domain 嵌套目录出现 .tsx 文件',
  );
});

await test('ALLOWED_EXTERNAL_DEPENDENCIES 作为单一权威白名单与无头测试夹具保持一致', () => {
  assert.ok(ALLOWED_EXTERNAL_DEPENDENCIES.size > 0);
  assert.doesNotThrow(() => {
    assertAllowedDependenciesConsistency(ALLOWED_EXTERNAL_DEPENDENCIES);
  });
  assert.throws(() => {
    assertAllowedDependenciesConsistency(new Set(['react']));
  }, /未在 ALLOWED_EXTERNAL_DEPENDENCIES 中登记/);
});

await test('checkFrontend 拦截跨层绕过 api/domain/router/state/ui/pages 公开入口导入并放行同层内部导入', (t) => {
  const root = createTempFrontend(t, {
    'api/schemas.ts': `export type Run = { id: string };\nexport const apiVal = 1;\n`,
    'api/index.ts': `export type { Run } from './schemas';\nexport { apiVal } from './schemas';\n`,
    'domain/format.ts': `import type { Run } from '../api/schemas';\nexport const formatRun = (run: Run) => run.id;\n`,
    'domain/helper.ts': `import { formatRun } from './format';\nexport const helper = formatRun;\n`,
    'domain/index.ts': `export { formatRun } from './format';\nexport { helper } from './helper';\n`,
    'router/location.ts': `import { formatRun } from '../domain/format';\nexport const loc = formatRun;\n`,
    'router/index.ts': `export { loc } from './location';\n`,
    'state/store.ts': `import { loc } from '../router/location';\nexport const store = loc;\n`,
    'state/index.ts': `export { store } from './store';\n`,
    'ui/button.tsx': `export const Button = () => null;\n`,
    'ui/panel.tsx': `import { Button } from './button';\nexport const Panel = () => Button;\n`,
    'ui/index.ts': `export { Button } from './button';\nexport { Panel } from './panel';\n`,
    'pages/home.tsx': `import { Button } from '../ui/button';\nexport const Home = () => Button;\n`,
    'pages/index.ts': `export { Home } from './home';\n`,
    'features/demo/use-demo.ts': `import { store } from '../../state/store';\nexport const useDemo = () => store;\n`,
    'features/demo/index.ts': `export { useDemo } from './use-demo';\n`,
    'app.tsx': `import { Home } from './pages/home';\nexport const App = () => Home;\n`,
  });

  const diagnostics = checkFrontend(root);
  const layerDiagnostics = diagnostics.filter(
    (d) => d.code === 'frontend-layer',
  );
  for (const expectedFile of [
    'domain/format.ts',
    'router/location.ts',
    'state/store.ts',
    'pages/home.tsx',
    'features/demo/use-demo.ts',
    'app.tsx',
  ]) {
    assert.ok(
      layerDiagnostics.some(
        (d) => d.file.endsWith(expectedFile) && d.message.includes('index.ts'),
      ),
      `应拦截 ${expectedFile} 绕过公开入口导入`,
    );
  }
  assert.equal(
    layerDiagnostics.some((d) => d.file.endsWith('api/index.ts')),
    false,
    'api 同层内部导入应放行',
  );
  assert.equal(
    layerDiagnostics.some((d) => d.file.endsWith('domain/helper.ts')),
    false,
    'domain 同层内部导入应放行',
  );
  assert.equal(
    layerDiagnostics.some((d) => d.file.endsWith('ui/panel.tsx')),
    false,
    'ui 同层内部导入应放行',
  );
});

await test('checkFrontend 拦截特性域纯视图 (*.tsx) 运行时导入 api/router/state（复现 b635807），并放行 import type 与 .ts hook', (t) => {
  const root = createTempFrontend(t, {
    'api/index.ts': `export type RunId = string;\nexport const fetchRuns = () => [];\n`,
    'router/index.ts': `export type PageSize = 10 | 25;\nexport const isPlainLeftClick = () => true;\n`,
    'state/index.ts': `export type PollingStatus = 'idle';\nexport const usePolling = () => 'idle';\n`,
    'ui/index.ts': `export const isPlainLeftClick = () => true;\n`,
    'features/bad-router/bad-view.tsx': `import { isPlainLeftClick } from '../../router';\nexport const BadRouterView = () => isPlainLeftClick;\n`,
    'features/bad-api/bad-view.tsx': `import { fetchRuns } from '../../api';\nexport const BadApiView = () => fetchRuns;\n`,
    'features/bad-state/bad-view.tsx': `import { usePolling } from '../../state';\nexport const BadStateView = () => usePolling;\n`,
    'features/good/use-good.ts': `import { fetchRuns } from '../../api';\nimport { isPlainLeftClick } from '../../router';\nimport { usePolling } from '../../state';\nexport const useGood = () => ({ fetchRuns, isPlainLeftClick, usePolling });\n`,
    'features/good/good-view.tsx': [
      `import type { RunId } from '../../api';`,
      `import { type PageSize } from '../../router';`,
      `import type { PollingStatus } from '../../state';`,
      `import { isPlainLeftClick } from '../../ui';`,
      `export const GoodView = (props: { id?: RunId; size?: PageSize; status?: PollingStatus }) => ({ props, isPlainLeftClick });`,
    ].join('\n'),
    'features/good/index.ts': `export { useGood } from './use-good';\nexport { GoodView } from './good-view';\n`,
  });

  const diagnostics = checkFrontend(root);
  const layerDiagnostics = diagnostics.filter(
    (d) => d.code === 'frontend-layer',
  );
  assert.equal(layerDiagnostics.length, 3);
  assert.ok(
    layerDiagnostics.some(
      (d) =>
        d.file.endsWith('features/bad-router/bad-view.tsx') &&
        d.message.includes('isPlainLeftClick') &&
        d.message.includes('import type'),
    ),
    '应复现并拦截 b635807：纯视图导入 ../../router',
  );
  assert.ok(
    layerDiagnostics.some((d) =>
      d.file.endsWith('features/bad-api/bad-view.tsx'),
    ),
    '应拦截纯视图运行时导入 ../../api',
  );
  assert.ok(
    layerDiagnostics.some((d) =>
      d.file.endsWith('features/bad-state/bad-view.tsx'),
    ),
    '应拦截纯视图运行时导入 ../../state',
  );
  assert.equal(
    diagnostics.some((d) => d.file.includes('features/good/')),
    false,
    '纯视图仅 import type 及 ../../ui 导入、以及 .ts hook 导入下层运行时应完全放行',
  );
});
