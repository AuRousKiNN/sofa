import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { basename, relative, resolve, sep } from 'node:path';
import type { TestContext } from 'node:test';
import { compileFunction } from 'node:vm';
import { build } from 'esbuild';
import type * as React from 'react';
import type * as ReactDomClient from 'react-dom/client';
import * as zod from 'zod';
import { Window } from 'happy-dom';

const cjsRequire = createRequire(import.meta.url);
const APP_ENTRY = resolve('apps/web/src/app.tsx');
const WEB_SRC_ROOT = resolve('apps/web/src');

const ALLOWED_SOURCE_PACKAGES = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  'zod',
  'lucide-react',
  'react-markdown',
  'remark-gfm',
  '@fontsource-variable/jetbrains-mono',
]);

const RUNTIME_EXTERNAL_NAMES = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  'zod',
] as const;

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

function isDispatchable(
  value: unknown,
): value is { dispatchEvent(event: unknown): boolean } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'dispatchEvent' in value &&
    typeof value.dispatchEvent === 'function'
  );
}

let cachedBundleText: string | null = null;

async function compileWebAppBundle(): Promise<string> {
  if (cachedBundleText !== null) return cachedBundleText;

  const result = await build({
    entryPoints: [APP_ENTRY],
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
            { filter: /\.(css|scss|less|woff2?|ttf|otf|eot)$/ },
            (args) => ({
              path: args.path,
              namespace: 'sofa-empty-style',
            }),
          );
          pluginBuild.onResolve(
            { filter: /^@fontsource(?:-variable)?\// },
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
            { filter: /\.(png|svg|jpe?g|gif|webp|ico)$/ },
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

          // 校验 apps/web/src 内的非相对导入仅限登记白名单
          pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
            const rel = relative(WEB_SRC_ROOT, args.importer);
            const fromWebSrc =
              args.importer !== '' &&
              !rel.startsWith('..') &&
              !rel.startsWith(sep);
            if (fromWebSrc && !isAllowedSourcePackage(args.path)) {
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

  const output = result.outputFiles[0];
  assert.ok(output, 'expected bundled output for apps/web/src/app.tsx');
  cachedBundleText = output.text;
  return cachedBundleText;
}

interface LoadedRuntimeExternals {
  readonly map: ReadonlyMap<string, unknown>;
  readonly react: typeof React;
  readonly reactDomClient: typeof ReactDomClient;
}

function loadRuntimeExternals(): LoadedRuntimeExternals {
  const reactMod = cjsRequire('react') as typeof React;
  const reactJsxMod = cjsRequire('react/jsx-runtime') as unknown;
  const reactDomMod = cjsRequire('react-dom') as unknown;
  const reactDomClientMod = cjsRequire(
    'react-dom/client',
  ) as typeof ReactDomClient;
  assert.equal(typeof reactMod.act, 'function');
  assert.equal(typeof reactDomClientMod.createRoot, 'function');

  return {
    map: new Map<string, unknown>([
      ['react', reactMod],
      ['react/jsx-runtime', reactJsxMod],
      ['react-dom', reactDomMod],
      ['react-dom/client', reactDomClientMod],
      ['zod', zod],
    ]),
    react: reactMod,
    reactDomClient: reactDomClientMod,
  };
}

function evaluateFreshAppComponent(
  bundleText: string,
  externals: ReadonlyMap<string, unknown>,
): React.ComponentType {
  const fn = compileFunction(bundleText, ['require', 'module', 'exports']) as (
    load: (specifier: string) => unknown,
    module: { exports: unknown },
    exports: unknown,
  ) => void;
  const mod: { exports: unknown } = { exports: {} };
  fn(
    (specifier: string) => {
      assert.ok(externals.has(specifier), `未声明的测试外部依赖: ${specifier}`);
      return externals.get(specifier);
    },
    mod,
    mod.exports,
  );
  assert.ok(
    typeof mod.exports === 'object' &&
      mod.exports !== null &&
      'App' in mod.exports &&
      typeof mod.exports.App === 'function',
    'apps/web/src/app.tsx must export App component',
  );
  return mod.exports.App as React.ComponentType;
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
  readonly path?: string;
  readonly fetchInterceptor?: FetchInterceptor;
}

export interface WebAppLinkInfo {
  readonly href: string;
  readonly text: string;
  readonly ariaLabel: string | null;
  readonly ariaCurrent: string | null;
  readonly element: unknown;
}

export interface WebAppHarness {
  readonly window: Window;
  readonly container: ReturnType<Window['document']['createElement']>;
  readonly uncaughtErrors: readonly unknown[];
  readonly currentPath: () => string;
  readonly text: () => string;
  readonly links: () => WebAppLinkInfo[];
  readonly clickElement: (element: unknown) => void;
  readonly clickLink: (
    matcher: string | RegExp,
    options?: { readonly href?: string | RegExp },
  ) => void;
  readonly clickButton: (matcher: string | RegExp) => void;
  readonly clickTab: (matcher: string | RegExp) => void;
  readonly fillInput: (
    ariaLabelOrPlaceholder: string | RegExp,
    value: string,
  ) => void;
  readonly selectOption: (ariaLabel: string | RegExp, value: string) => void;
  readonly navigate: (pathAndSearch: string) => void;
  readonly back: () => void;
  readonly waitFor: (
    predicate: () => boolean,
    options?: { readonly timeoutMs?: number; readonly label?: string },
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

let activeMountDispose: (() => Promise<void>) | null = null;

/**
 * React 无头集成测试挂载夹具：
 * - 使用 esbuild 在内存中打包真实前端根组件（apps/web/src/app.tsx）
 * - 样式/字体转空模块、图片转占位 URL，强制校验运行时外部依赖仅限白名单
 * - 通过 happy-dom 独立窗口与真实 react-dom/client 挂载，将 fetch 转发至本地只读 HTTP 服务
 * - 测试结束钩子中完整卸载并还原全局环境
 */
export async function mountWebApp(
  t: TestContext,
  options: MountWebAppOptions,
): Promise<WebAppHarness> {
  if (activeMountDispose !== null) {
    await activeMountDispose();
  }

  const bundleText = await compileWebAppBundle();

  const baseUrl = new URL(options.url).origin;
  const initialUrl = options.path
    ? new URL(options.path, baseUrl).toString()
    : options.url;
  const win = new Window({ url: initialUrl });

  const previousDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    previousDescriptors.set(
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    );
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: Reflect.get(win, key),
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
  Object.defineProperty(win, 'fetch', {
    configurable: true,
    writable: true,
    value: forwardedFetch,
  });

  // 在全局 window / document 就绪后再加载 react-dom，确保其正确识别 DOM 事件环境
  const { map: externalMap, react, reactDomClient } = loadRuntimeExternals();

  const uncaughtErrors: unknown[] = [];
  const onWindowError = (event: unknown) => {
    uncaughtErrors.push(event);
  };
  const onUnhandledRejection = (event: unknown) => {
    uncaughtErrors.push(event);
  };
  win.addEventListener('error', onWindowError);
  win.addEventListener('unhandledrejection', onUnhandledRejection);

  const container = win.document.createElement('div');
  win.document.body.appendChild(container);
  let root: ReactDomClient.Root | null = null;

  let unmounted = false;
  let disposed = false;

  const unmount = (): void => {
    if (unmounted) return;
    unmounted = true;
    if (root !== null) {
      const mountedRoot = root;
      react.act(() => {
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
      win.removeEventListener('error', onWindowError);
      win.removeEventListener('unhandledrejection', onUnhandledRejection);
      await win.happyDOM.close();
    } finally {
      if (activeMountDispose === dispose) {
        activeMountDispose = null;
      }
      globalThis.fetch = originalFetch;
      for (const key of GLOBAL_DOM_KEYS) {
        const desc = previousDescriptors.get(key);
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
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

  activeMountDispose = dispose;

  t.after(async () => {
    await dispose();
  });

  const App = evaluateFreshAppComponent(bundleText, externalMap);
  root = reactDomClient.createRoot(container);

  react.act(() => {
    root.render(react.createElement(App));
  });

  const currentPath = (): string =>
    `${win.location.pathname}${win.location.search}`;

  const text = (): string => container.textContent ?? '';

  const links = (): WebAppLinkInfo[] =>
    [...container.querySelectorAll('a')].map((anchor) => ({
      href: anchor.getAttribute('href') ?? '',
      text: (anchor.textContent ?? '').trim(),
      ariaLabel: anchor.getAttribute('aria-label'),
      ariaCurrent: anchor.getAttribute('aria-current'),
      element: anchor,
    }));

  const clickElement = (element: unknown): void => {
    assert.ok(isDispatchable(element), '目标元素不支持 dispatchEvent');
    react.act(() => {
      element.dispatchEvent(
        new win.MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          button: 0,
        }),
      );
    });
  };

  const clickLink = (
    matcher: string | RegExp,
    filter?: { readonly href?: string | RegExp },
  ): void => {
    const matched = links().find((item) => {
      const textOk =
        matchesText(item.ariaLabel, matcher) || matchesText(item.text, matcher);
      const hrefOk =
        filter?.href === undefined || matchesText(item.href, filter.href);
      return textOk && hrefOk;
    });
    assert.ok(
      matched,
      `未找到匹配链接 (${String(matcher)})；当前链接: ${links()
        .map((l) => `${l.text}[aria-label=${l.ariaLabel ?? ''}][${l.href}]`)
        .join(', ')}`,
    );
    clickElement(matched.element);
  };

  const clickButton = (matcher: string | RegExp): void => {
    const buttons = [...container.querySelectorAll('button')];
    const matched = buttons.find((btn) => {
      if (btn.hasAttribute('disabled')) return false;
      return (
        matchesText(btn.getAttribute('aria-label'), matcher) ||
        matchesText(btn.textContent, matcher)
      );
    });
    assert.ok(
      matched,
      `未找到可用按钮 (${String(matcher)})；当前按钮: ${buttons
        .map(
          (b) =>
            `${(b.textContent ?? '').trim()}[aria-label=${b.getAttribute('aria-label') ?? ''}]${b.hasAttribute('disabled') ? '(disabled)' : ''}`,
        )
        .join(', ')}`,
    );
    clickElement(matched);
  };

  const clickTab = (matcher: string | RegExp): void => {
    const tabs = [...container.querySelectorAll('[role="tab"]')];
    const matched = tabs.find(
      (tab) =>
        matchesText(tab.getAttribute('aria-label'), matcher) ||
        matchesText(tab.textContent, matcher),
    );
    assert.ok(
      matched,
      `未找到 Tab (${String(matcher)})；当前 Tab: ${tabs
        .map((tab) => (tab.textContent ?? '').trim())
        .join(', ')}`,
    );
    clickElement(matched);
  };

  const fillInput = (
    ariaLabelOrPlaceholder: string | RegExp,
    value: string,
  ): void => {
    const inputs = [...container.querySelectorAll('input')];
    const input = inputs.find(
      (el) =>
        matchesText(el.getAttribute('aria-label'), ariaLabelOrPlaceholder) ||
        matchesText(el.getAttribute('placeholder'), ariaLabelOrPlaceholder),
    );
    assert.ok(
      input,
      `未找到输入框 (${String(ariaLabelOrPlaceholder)})；当前输入框: ${inputs
        .map(
          (el) =>
            `[aria-label=${el.getAttribute('aria-label') ?? ''}, placeholder=${el.getAttribute('placeholder') ?? ''}]`,
        )
        .join(', ')}`,
    );
    const descriptor = Object.getOwnPropertyDescriptor(
      win.HTMLInputElement.prototype,
      'value',
    );
    react.act(() => {
      descriptor?.set?.call(input, value);
      input.dispatchEvent(new win.InputEvent('input', { bubbles: true }));
      input.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
  };

  const selectOption = (ariaLabel: string | RegExp, value: string): void => {
    const selects = [...container.querySelectorAll('select')];
    const select = selects.find((el) =>
      matchesText(el.getAttribute('aria-label'), ariaLabel),
    );
    assert.ok(
      select,
      `未找到下拉框 (${String(ariaLabel)})；当前下拉框: ${selects
        .map((el) => el.getAttribute('aria-label') ?? '')
        .join(', ')}`,
    );
    const descriptor = Object.getOwnPropertyDescriptor(
      win.HTMLSelectElement.prototype,
      'value',
    );
    react.act(() => {
      descriptor?.set?.call(select, value);
      select.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
  };

  const navigate = (pathAndSearch: string): void => {
    const next = new URL(pathAndSearch, baseUrl);
    react.act(() => {
      win.history.pushState(null, '', `${next.pathname}${next.search}`);
      win.dispatchEvent(new win.PopStateEvent('popstate'));
    });
  };

  const back = (): void => {
    react.act(() => {
      win.history.back();
    });
  };

  const waitFor = async (
    predicate: () => boolean,
    waitOptions?: { readonly timeoutMs?: number; readonly label?: string },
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
    window: win,
    container,
    uncaughtErrors,
    currentPath,
    text,
    links,
    clickElement,
    clickLink,
    clickButton,
    clickTab,
    fillInput,
    selectOption,
    navigate,
    back,
    waitFor,
    unmount,
    dispose,
  };
}
