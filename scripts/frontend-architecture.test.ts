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
    'domain/format.ts': `import type { Run } from '../api/schemas';\nexport function formatRun(run: Run) { return run.id; }\n`,
    'domain/index.ts': `export { formatRun } from './format';\n`,
    'router/index.ts': `import { formatRun } from '../domain';\nexport const routeHelper = formatRun;\n`,
    'state/index.ts': `import { routeHelper } from '../router';\nexport const stateHelper = routeHelper;\n`,
    'ui/index.tsx': `import Markdown from 'react-markdown';\nimport remarkGfm from 'remark-gfm';\nimport { Check } from 'lucide-react';\nimport { formatRun } from '../domain';\nexport const Badge = () => ({ Markdown, remarkGfm, Check, formatRun });\n`,
    'features/shell/shell-view.tsx': `import { Badge } from '../../ui';\nimport { stateHelper } from '../../state';\nexport const ShellView = () => ({ Badge, stateHelper });\n`,
    'features/shell/index.ts': `export { ShellView } from './shell-view';\n`,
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
    'domain/nested/pure.ts': [
      `import type { RunSummary } from '../../api/schemas';`,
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
