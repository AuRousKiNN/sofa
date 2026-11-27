import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, relative, resolve, sep } from 'node:path';
import type { TestContext } from 'node:test';
import { compileFunction } from 'node:vm';
import { build } from 'esbuild';
import { Window } from 'happy-dom';
import type { Element as HappyDomElement } from 'happy-dom';
import type * as React from 'react';
import * as zod from 'zod';

const cjsRequire = createRequire(import.meta.url);
const APP_ENTRY = resolve('apps/web/src/app.tsx');
const WEB_SRC_ROOT = resolve('apps/web/src');

function loadCommonJsModule(specifier: string): unknown {
  const loaded: unknown = cjsRequire(specifier);
  return loaded;
}

interface RuntimeExternalSpec {
  readonly specifier: string;
  readonly mode: 'runtime-external';
  readonly load: () => unknown;
}

interface BundledPackageSpec {
  readonly specifier: string;
  readonly mode: 'bundled';
}

type AllowedPackageSpec = RuntimeExternalSpec | BundledPackageSpec;

/**
 * 前端无头测试允许依赖的单一声明表：
 * - `runtime-external`：esbuild 标记为 external，并在 DOM 就绪后由运行时注入
 * - `bundled`：由 esbuild 直接内联打包的纯前端依赖
 */
const ALLOWED_PACKAGE_REGISTRY = [
  {
    specifier: 'react',
    mode: 'runtime-external',
    load: () => loadCommonJsModule('react'),
  },
  {
    specifier: 'react/jsx-runtime',
    mode: 'runtime-external',
    load: () => loadCommonJsModule('react/jsx-runtime'),
  },
  {
    specifier: 'react-dom',
    mode: 'runtime-external',
    load: () => loadCommonJsModule('react-dom'),
  },
  {
    specifier: 'react-dom/client',
    mode: 'runtime-external',
    load: () => loadCommonJsModule('react-dom/client'),
  },
  {
    specifier: 'zod',
    mode: 'runtime-external',
    load: () => zod,
  },
  { specifier: 'lucide-react', mode: 'bundled' },
  { specifier: 'react-markdown', mode: 'bundled' },
  { specifier: 'remark-gfm', mode: 'bundled' },
  { specifier: '@fontsource-variable/jetbrains-mono', mode: 'bundled' },
] as const satisfies readonly AllowedPackageSpec[];

const ALLOWED_SOURCE_PACKAGES = new Set<string>(
  ALLOWED_PACKAGE_REGISTRY.map((entry) => entry.specifier),
);

const RUNTIME_EXTERNAL_SPECS: readonly RuntimeExternalSpec[] =
  ALLOWED_PACKAGE_REGISTRY.filter((entry) => entry.mode === 'runtime-external');

const RUNTIME_EXTERNAL_NAMES: readonly string[] = RUNTIME_EXTERNAL_SPECS.map(
  (entry) => entry.specifier,
);

function packageRootName(specifier: string): string {
  if (specifier.startsWith('@')) {
    const [scope, name] = specifier.split('/');
    return scope && name ? `${scope}/${name}` : specifier;
  }
  return specifier.split('/')[0] ?? specifier;
}

function isAllowedSourcePackage(specifier: string): boolean {
  if (ALLOWED_SOURCE_PACKAGES.has(specifier)) return true;
  return ALLOWED_SOURCE_PACKAGES.has(packageRootName(specifier));
}

function normalizePathForComparison(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

export interface BundleHeadlessModuleOptions {
  readonly entryPoint: string;
  readonly sourceRoot: string;
}

/**
 * 使用无头测试约束打包前端模块：
 * - 样式（.css）与字体（.woff/.woff2、@fontsource-variable/*）转为空模块
 * - 图片资源（.png/.svg/.jpg/.jpeg/.webp/.ico）转为确定性占位路径
 * - 校验 sourceRoot 内的裸包导入仅限 ALLOWED_PACKAGE_REGISTRY
 */
export async function bundleHeadlessModule(
  options: BundleHeadlessModuleOptions,
): Promise<string> {
  const normalizedSourceRoot = normalizePathForComparison(options.sourceRoot);

  const buildResult = await build({
    entryPoints: [options.entryPoint],
    write: false,
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    external: [...RUNTIME_EXTERNAL_NAMES],
    plugins: [
      {
        name: 'sofa-web-headless-fixture',
        setup(pluginBuild) {
          // 样式与字体导入在无头测试中转为空模块，避免 DOM/CSS 副作用
          pluginBuild.onResolve(
            { filter: /(^@fontsource-variable\/|\.(css|woff2?)$)/ },
            (args) => ({
              path: args.path,
              namespace: 'sofa-empty-style',
            }),
          );
          pluginBuild.onLoad(
            { filter: /.*/, namespace: 'sofa-empty-style' },
            () => ({
              contents: '',
              loader: 'js',
            }),
          );

          // 图片资源转为确定性占位 URL
          pluginBuild.onResolve(
            { filter: /\.(png|svg|jpe?g|webp|ico)$/ },
            (args) => ({
              path: args.path,
              namespace: 'sofa-placeholder-asset',
            }),
          );
          pluginBuild.onLoad(
            { filter: /.*/, namespace: 'sofa-placeholder-asset' },
            (args) => ({
              contents: `export default ${JSON.stringify(`/__test_asset__/${basename(args.path)}`)};`,
              loader: 'js',
            }),
          );

          // 校验 sourceRoot 内的非相对导入仅限登记白名单
          pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
            if (args.importer === '') return undefined;
            const normalizedImporter = normalizePathForComparison(
              args.importer,
            );
            const relativeImporterPath = relative(
              normalizedSourceRoot,
              normalizedImporter,
            );
            const isFromSourceRoot =
              !relativeImporterPath.startsWith('..') &&
              !relativeImporterPath.startsWith(sep);
            if (isFromSourceRoot && !isAllowedSourcePackage(args.path)) {
              return {
                errors: [
                  {
                    text: `未声明的测试外部依赖: ${args.path}`,
                  },
                ],
              };
            }
            return undefined;
          });
        },
      },
    ],
  });

  const output = buildResult.outputFiles[0];
  assert.ok(output, `expected bundled output for ${options.entryPoint}`);
  return output.text;
}

let cachedAppBundleText: string | null = null;

async function compileWebAppBundle(): Promise<string> {
  if (cachedAppBundleText !== null) return cachedAppBundleText;
  cachedAppBundleText = await bundleHeadlessModule({
    entryPoint: APP_ENTRY,
    sourceRoot: WEB_SRC_ROOT,
  });
  return cachedAppBundleText;
}

interface ReactRuntime {
  readonly act: {
    (callback: () => Promise<void>): Promise<void>;
    (callback: () => void): void;
  };
  readonly createElement: (
    component: React.ComponentType,
  ) => React.ReactElement;
}

interface ReactDomRoot {
  readonly render: (element: React.ReactElement) => void;
  readonly unmount: () => void;
}

interface ReactDomClientRuntime {
  readonly createRoot: (container: HappyDomElement) => unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isReactRuntime(value: unknown): value is ReactRuntime {
  return (
    isRecord(value) &&
    typeof value.act === 'function' &&
    typeof value.createElement === 'function'
  );
}

function isReactDomClientRuntime(
  value: unknown,
): value is ReactDomClientRuntime {
  return isRecord(value) && typeof value.createRoot === 'function';
}

function isReactDomRoot(value: unknown): value is ReactDomRoot {
  return (
    isRecord(value) &&
    typeof value.render === 'function' &&
    typeof value.unmount === 'function'
  );
}

function isAppComponent(value: unknown): value is React.ComponentType {
  return typeof value === 'function' && value.length <= 1;
}

function isAppModuleExports(
  value: unknown,
): value is { readonly App: React.ComponentType } {
  return isRecord(value) && isAppComponent(value.App);
}

interface LoadedRuntimeExternals {
  readonly externals: ReadonlyMap<string, unknown>;
  readonly react: ReactRuntime;
  readonly reactDomClient: ReactDomClientRuntime;
}

function loadRuntimeExternals(): LoadedRuntimeExternals {
  const externals = new Map<string, unknown>();
  for (const entry of RUNTIME_EXTERNAL_SPECS) {
    externals.set(entry.specifier, entry.load());
  }

  const reactModule: unknown = externals.get('react');
  if (!isReactRuntime(reactModule)) {
    assert.fail('react 运行时缺少 act 或 createElement 导出');
  }

  const reactDomClientModule: unknown = externals.get('react-dom/client');
  if (!isReactDomClientRuntime(reactDomClientModule)) {
    assert.fail('react-dom/client 运行时缺少 createRoot 导出');
  }

  return {
    externals,
    react: reactModule,
    reactDomClient: reactDomClientModule,
  };
}

function evaluateFreshAppComponent(
  bundleText: string,
  externals: ReadonlyMap<string, unknown>,
): React.ComponentType {
  const compiledModuleEvaluator = compileFunction(bundleText, [
    'require',
    'module',
    'exports',
  ]);
  assert.equal(
    compiledModuleEvaluator.length,
    3,
    'compiled CommonJS module wrapper must accept (require, module, exports)',
  );

  const moduleRecord: { exports: unknown } = { exports: {} };
  const requireExternal = (specifier: string): unknown => {
    assert.ok(externals.has(specifier), `未声明的测试外部依赖: ${specifier}`);
    return externals.get(specifier);
  };

  Reflect.apply(compiledModuleEvaluator, undefined, [
    requireExternal,
    moduleRecord,
    moduleRecord.exports,
  ]);

  if (!isAppModuleExports(moduleRecord.exports)) {
    assert.fail('apps/web/src/app.tsx must export App component');
  }
  return moduleRecord.exports.App;
}

export interface FetchInterceptorContext {
  readonly url: string;
  readonly pathname: string;
  readonly search: string;
  readonly init: RequestInit | undefined;
  readonly proceed: () => Promise<Response>;
}

export type FetchInterceptor = (
  ctx: FetchInterceptorContext,
) => Promise<Response>;

export interface MountWebAppOptions {
  readonly url: string;
  readonly path?: string | undefined;
  readonly fetchInterceptor?: FetchInterceptor | undefined;
}

export interface WebAppLinkInfo {
  readonly href: string;
  readonly text: string;
  readonly ariaLabel: string | null;
  readonly ariaCurrent: string | null;
  readonly element: HappyDomElement;
}

export interface ClickLinkOptions {
  readonly matcher: string | RegExp;
  readonly href?: string | RegExp | undefined;
}

export interface FillInputOptions {
  readonly label: string | RegExp;
  readonly value: string;
}

export interface SelectOptionOptions {
  readonly label: string | RegExp;
  readonly value: string;
}

export interface WaitForOptions {
  readonly timeoutMs?: number | undefined;
  readonly label?: string | undefined;
}

export interface WebAppHarness {
  readonly uncaughtErrors: readonly unknown[];
  readonly currentPath: () => string;
  readonly text: () => string;
  readonly activeTabLabel: () => string | null;
  readonly links: () => WebAppLinkInfo[];
  readonly clickElement: (element: HappyDomElement) => void;
  readonly clickLink: (options: ClickLinkOptions) => void;
  readonly clickButton: (matcher: string | RegExp) => void;
  readonly clickTab: (matcher: string | RegExp) => void;
  readonly fillInput: (options: FillInputOptions) => void;
  readonly selectOption: (options: SelectOptionOptions) => void;
  readonly navigate: (pathAndSearch: string) => void;
  readonly waitFor: (
    predicate: () => boolean,
    options?: WaitForOptions,
  ) => Promise<void>;
  readonly unmount: () => void;
  readonly dispose: () => Promise<void>;
}

function matchesText(
  candidate: string | null | undefined,
  matcher: string | RegExp,
): boolean {
  const value = (candidate ?? '').trim();
  if (typeof matcher === 'string') return value.includes(matcher);
  return matcher.test(value);
}

const GLOBAL_DOM_KEYS = [
  'window',
  'document',
  'navigator',
  'location',
  'history',
  'Event',
  'InputEvent',
  'MouseEvent',
  'KeyboardEvent',
  'CustomEvent',
  'PopStateEvent',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLSelectElement',
  'HTMLTextAreaElement',
  'HTMLAnchorElement',
  'HTMLButtonElement',
  'Element',
  'Node',
] as const;

interface FindInteractiveElementOptions {
  readonly selector: string;
  readonly kindLabel: string;
  readonly matcher: string | RegExp;
  readonly matches: (element: HappyDomElement) => boolean;
  readonly describe: (element: HappyDomElement) => string;
}

/**
 * React 无头集成测试挂载夹具：
 * - 使用 esbuild 在内存中打包真实前端根组件（apps/web/src/app.tsx）
 * - 样式/字体转空模块、图片转占位 URL，强制校验运行时外部依赖仅限白名单
 * - 通过 happy-dom 独立窗口与真实 react-dom/client 挂载，将 fetch 转发至本地只读 HTTP 服务
 * - 同步捕获 window、process 及 console.error 异常，并在 dispose 中完整还原全局环境
 */
export async function mountWebApp(
  testContext: TestContext,
  options: MountWebAppOptions,
): Promise<WebAppHarness> {
  const bundleText = await compileWebAppBundle();

  const baseUrl = new URL(options.url).origin;
  const initialUrl = options.path
    ? new URL(options.path, baseUrl).toString()
    : options.url;
  const domWindow = new Window({ url: initialUrl });

  const previousDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    previousDescriptors.set(
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    );
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: Reflect.get(domWindow, key),
    });
  }

  const previousAct = Object.getOwnPropertyDescriptor(
    globalThis,
    'IS_REACT_ACT_ENVIRONMENT',
  );
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    writable: true,
    value: true,
  });

  const originalFetch = globalThis.fetch;
  const forwardedFetch: typeof fetch = (input, init) => {
    const targetUrl =
      typeof input === 'string'
        ? new URL(input, baseUrl)
        : input instanceof URL
          ? new URL(input.pathname + input.search, baseUrl)
          : new URL(input.url, baseUrl);
    const proceed = () =>
      input instanceof Request
        ? originalFetch(new Request(targetUrl.toString(), input), init)
        : originalFetch(targetUrl.toString(), init);

    if (options.fetchInterceptor) {
      return options.fetchInterceptor({
        url: targetUrl.toString(),
        pathname: targetUrl.pathname,
        search: targetUrl.search,
        init,
        proceed,
      });
    }
    return proceed();
  };

  globalThis.fetch = forwardedFetch;
  Object.defineProperty(domWindow, 'fetch', {
    configurable: true,
    writable: true,
    value: forwardedFetch,
  });

  const uncaughtErrors: unknown[] = [];
  const onWindowError = (event: unknown): void => {
    uncaughtErrors.push(event);
  };
  const onWindowUnhandledRejection = (event: unknown): void => {
    uncaughtErrors.push(event);
  };
  const onProcessUnhandledRejection = (reason: unknown): void => {
    uncaughtErrors.push(reason);
  };
  const onProcessUncaughtException = (error: Error): void => {
    uncaughtErrors.push(error);
  };
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]): void => {
    uncaughtErrors.push(args.length === 1 ? args[0] : args);
    originalConsoleError.apply(console, args);
  };

  domWindow.addEventListener('error', onWindowError);
  domWindow.addEventListener('unhandledrejection', onWindowUnhandledRejection);
  process.on('unhandledRejection', onProcessUnhandledRejection);
  process.on('uncaughtException', onProcessUncaughtException);

  const container = domWindow.document.createElement('div');
  domWindow.document.body.appendChild(container);

  let reactRuntime: ReactRuntime | null = null;
  let root: ReactDomRoot | null = null;
  let unmounted = false;
  let disposed = false;

  const unmount = (): void => {
    if (unmounted) return;
    unmounted = true;
    if (root !== null && reactRuntime !== null) {
      const mountedRoot = root;
      reactRuntime.act(() => {
        mountedRoot.unmount();
      });
    }
  };

  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    try {
      unmount();
      await Promise.resolve();
      domWindow.removeEventListener('error', onWindowError);
      domWindow.removeEventListener(
        'unhandledrejection',
        onWindowUnhandledRejection,
      );
      await domWindow.happyDOM.close();
    } finally {
      console.error = originalConsoleError;
      process.off('unhandledRejection', onProcessUnhandledRejection);
      process.off('uncaughtException', onProcessUncaughtException);
      globalThis.fetch = originalFetch;
      for (const key of GLOBAL_DOM_KEYS) {
        const previousDescriptor = previousDescriptors.get(key);
        if (previousDescriptor) {
          Object.defineProperty(globalThis, key, previousDescriptor);
        } else {
          Reflect.deleteProperty(globalThis, key);
        }
      }
      if (previousAct) {
        Object.defineProperty(
          globalThis,
          'IS_REACT_ACT_ENVIRONMENT',
          previousAct,
        );
      } else {
        Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
      }
    }
  };

  testContext.after(async () => {
    await dispose();
  });

  try {
    // 在全局 window / document 就绪后再加载 react-dom，确保其正确识别 DOM 事件环境
    const { externals, react, reactDomClient } = loadRuntimeExternals();
    reactRuntime = react;

    const App = evaluateFreshAppComponent(bundleText, externals);
    const createdRoot = reactDomClient.createRoot(container);
    if (!isReactDomRoot(createdRoot)) {
      assert.fail(
        'react-dom/client createRoot 未返回包含 render 与 unmount 的根节点',
      );
    }
    root = createdRoot;

    react.act(() => {
      createdRoot.render(react.createElement(App));
    });
  } catch (cause) {
    await dispose();
    throw cause;
  }

  const react = reactRuntime;

  const currentPath = (): string =>
    `${domWindow.location.pathname}${domWindow.location.search}`;

  const text = (): string => container.textContent ?? '';

  const activeTabLabel = (): string | null => {
    const activeTab = container.querySelector(
      '[role="tab"][aria-selected="true"]',
    );
    if (activeTab === null) return null;
    const labelSpan = activeTab.querySelector('span');
    const rawLabel = labelSpan?.textContent ?? activeTab.textContent ?? '';
    const trimmed = rawLabel.trim();
    return trimmed === '' ? null : trimmed;
  };

  const links = (): WebAppLinkInfo[] =>
    [...container.querySelectorAll('a')].map((anchor) => ({
      href: anchor.getAttribute('href') ?? '',
      text: (anchor.textContent ?? '').trim(),
      ariaLabel: anchor.getAttribute('aria-label'),
      ariaCurrent: anchor.getAttribute('aria-current'),
      element: anchor,
    }));

  const findInteractiveElement = (
    query: FindInteractiveElementOptions,
  ): HappyDomElement => {
    const candidates = [...container.querySelectorAll(query.selector)];
    const matched = candidates.find(query.matches);
    assert.ok(
      matched,
      `未找到${query.kindLabel} (${String(query.matcher)})；当前${query.kindLabel}: ${candidates
        .map(query.describe)
        .join(', ')}`,
    );
    return matched;
  };

  const clickElement = (element: HappyDomElement): void => {
    react.act(() => {
      element.dispatchEvent(
        new domWindow.MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          button: 0,
        }),
      );
    });
  };

  const clickLink = ({ matcher, href }: ClickLinkOptions): void => {
    const matchedAnchor = findInteractiveElement({
      selector: 'a',
      kindLabel: '匹配链接',
      matcher,
      matches: (anchor) => {
        const textMatches =
          matchesText(anchor.getAttribute('aria-label'), matcher) ||
          matchesText(anchor.textContent, matcher);
        const hrefMatches =
          href === undefined ||
          matchesText(anchor.getAttribute('href') ?? '', href);
        return textMatches && hrefMatches;
      },
      describe: (anchor) =>
        `${(anchor.textContent ?? '').trim()}[aria-label=${anchor.getAttribute('aria-label') ?? ''}][${anchor.getAttribute('href') ?? ''}]`,
    });
    clickElement(matchedAnchor);
  };

  const clickButton = (matcher: string | RegExp): void => {
    const matchedButton = findInteractiveElement({
      selector: 'button',
      kindLabel: '可用按钮',
      matcher,
      matches: (button) =>
        !button.hasAttribute('disabled') &&
        (matchesText(button.getAttribute('aria-label'), matcher) ||
          matchesText(button.textContent, matcher)),
      describe: (button) =>
        `${(button.textContent ?? '').trim()}[aria-label=${button.getAttribute('aria-label') ?? ''}]${button.hasAttribute('disabled') ? '(disabled)' : ''}`,
    });
    clickElement(matchedButton);
  };

  const clickTab = (matcher: string | RegExp): void => {
    const matchedTab = findInteractiveElement({
      selector: '[role="tab"]',
      kindLabel: 'Tab',
      matcher,
      matches: (tab) =>
        matchesText(tab.getAttribute('aria-label'), matcher) ||
        matchesText(tab.textContent, matcher),
      describe: (tab) => (tab.textContent ?? '').trim(),
    });
    clickElement(matchedTab);
  };

  const fillInput = ({ label, value }: FillInputOptions): void => {
    const matchedInput = findInteractiveElement({
      selector: 'input',
      kindLabel: '输入框',
      matcher: label,
      matches: (input) =>
        matchesText(input.getAttribute('aria-label'), label) ||
        matchesText(input.getAttribute('placeholder'), label),
      describe: (input) =>
        `[aria-label=${input.getAttribute('aria-label') ?? ''}, placeholder=${input.getAttribute('placeholder') ?? ''}]`,
    });
    const valueDescriptor = Object.getOwnPropertyDescriptor(
      domWindow.HTMLInputElement.prototype,
      'value',
    );
    react.act(() => {
      valueDescriptor?.set?.call(matchedInput, value);
      matchedInput.dispatchEvent(
        new domWindow.InputEvent('input', { bubbles: true }),
      );
      matchedInput.dispatchEvent(
        new domWindow.Event('change', { bubbles: true }),
      );
    });
  };

  const selectOption = ({ label, value }: SelectOptionOptions): void => {
    const matchedSelect = findInteractiveElement({
      selector: 'select',
      kindLabel: '下拉框',
      matcher: label,
      matches: (select) =>
        matchesText(select.getAttribute('aria-label'), label),
      describe: (select) => select.getAttribute('aria-label') ?? '',
    });
    const valueDescriptor = Object.getOwnPropertyDescriptor(
      domWindow.HTMLSelectElement.prototype,
      'value',
    );
    react.act(() => {
      valueDescriptor?.set?.call(matchedSelect, value);
      matchedSelect.dispatchEvent(
        new domWindow.Event('change', { bubbles: true }),
      );
    });
  };

  const navigate = (pathAndSearch: string): void => {
    const nextUrl = new URL(pathAndSearch, baseUrl);
    react.act(() => {
      domWindow.history.pushState(
        null,
        '',
        `${nextUrl.pathname}${nextUrl.search}`,
      );
      domWindow.dispatchEvent(new domWindow.PopStateEvent('popstate'));
    });
  };

  const waitFor = async (
    predicate: () => boolean,
    waitOptions?: WaitForOptions,
  ): Promise<void> => {
    const timeoutMs = waitOptions?.timeoutMs ?? 5000;
    const deadline = Date.now() + timeoutMs;
    while (!predicate() && Date.now() < deadline) {
      await react.act(async () => {
        await new Promise((resolveTimer) => setTimeout(resolveTimer, 15));
      });
    }
    assert.ok(
      predicate(),
      `等待条件超时${waitOptions?.label ? `（${waitOptions.label}）` : ''}；当前路径: ${currentPath()}；页面文本: ${text().slice(0, 600)}`,
    );
  };

  return {
    uncaughtErrors,
    currentPath,
    text,
    activeTabLabel,
    links,
    clickElement,
    clickLink,
    clickButton,
    clickTab,
    fillInput,
    selectOption,
    navigate,
    waitFor,
    unmount,
    dispose,
  };
}
