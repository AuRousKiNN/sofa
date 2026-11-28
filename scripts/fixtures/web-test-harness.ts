import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, relative, resolve, sep } from 'node:path';
import type { TestContext } from 'node:test';
import { compileFunction } from 'node:vm';
import { build } from 'esbuild';
import type { Plugin } from 'esbuild';
import { Window } from 'happy-dom';
import type { Element as HappyDomElement } from 'happy-dom';
import type * as React from 'react';

const cjsRequire = createRequire(import.meta.url);

export const GLOBAL_DOM_KEYS = [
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

export const REACT_RUNTIME_EXTERNAL_NAMES = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
] as const;

export interface ReactRuntime {
  readonly act: {
    (callback: () => Promise<void>): Promise<void>;
    (callback: () => void): void;
  };
  readonly createElement: typeof React.createElement;
}

export interface ReactDomRoot {
  readonly render: (element: React.ReactElement) => void;
  readonly unmount: () => void;
}

export interface ReactDomClientRuntime {
  readonly createRoot: (container: HappyDomElement) => unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isReactRuntime(value: unknown): value is ReactRuntime {
  return (
    isRecord(value) &&
    typeof value.act === 'function' &&
    typeof value.createElement === 'function'
  );
}

export function isReactDomClientRuntime(
  value: unknown,
): value is ReactDomClientRuntime {
  return isRecord(value) && typeof value.createRoot === 'function';
}

export function isReactDomRoot(value: unknown): value is ReactDomRoot {
  return (
    isRecord(value) &&
    typeof value.render === 'function' &&
    typeof value.unmount === 'function'
  );
}

export function loadCommonJsModule(specifier: string): unknown {
  const loaded: unknown = cjsRequire(specifier);
  return loaded;
}

export interface LoadedReactTestRuntime {
  readonly externals: ReadonlyMap<string, unknown>;
  readonly react: ReactRuntime;
  readonly reactDomClient: ReactDomClientRuntime;
}

/**
 * 在全局 DOM 环境就绪后延迟加载 React / ReactDOM 运行时，
 * 避免模块顶层静态 import 导致 react-dom 在无 window/document 时初始化事件系统。
 */
export function loadReactTestRuntime(): LoadedReactTestRuntime {
  const externals = new Map<string, unknown>();
  for (const specifier of REACT_RUNTIME_EXTERNAL_NAMES) {
    externals.set(specifier, loadCommonJsModule(specifier));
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

export interface InstallHappyDomOptions {
  readonly url?: string | undefined;
  readonly enableReactAct?: boolean | undefined;
}

export type HappyDomWindow = Window;

export interface HappyDomSession {
  readonly window: HappyDomWindow;
  readonly document: HappyDomWindow['document'];
  readonly restore: () => Promise<void>;
}

/**
 * 安装独立 happy-dom 窗口并接管 globalThis DOM 全局变量，
 * 返回幂等的 restore() 以完整关闭窗口并还原所有原有属性描述符。
 */
export function installHappyDomGlobals(
  options?: InstallHappyDomOptions,
): HappyDomSession {
  const domWindow = new Window({ url: options?.url ?? 'http://localhost/' });
  const enableReactAct = options?.enableReactAct ?? true;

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

  const previousAct = enableReactAct
    ? Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
    : undefined;
  if (enableReactAct) {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
      configurable: true,
      writable: true,
      value: true,
    });
  }

  let restored = false;
  const restore = async (): Promise<void> => {
    if (restored) return;
    restored = true;
    try {
      await domWindow.happyDOM.close();
    } finally {
      for (const key of GLOBAL_DOM_KEYS) {
        const previousDescriptor = previousDescriptors.get(key);
        if (previousDescriptor) {
          Object.defineProperty(globalThis, key, previousDescriptor);
        } else {
          Reflect.deleteProperty(globalThis, key);
        }
      }
      if (enableReactAct) {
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
    }
  };

  return {
    window: domWindow,
    document: domWindow.document,
    restore,
  };
}

export interface MountReactDomOptions {
  readonly url?: string | undefined;
}

export interface MountedReactDom {
  readonly window: Window;
  readonly document: Window['document'];
  readonly container: HappyDomElement;
  readonly react: ReactRuntime;
  readonly externals: ReadonlyMap<string, unknown>;
  readonly act: ReactRuntime['act'];
  readonly createElement: ReactRuntime['createElement'];
  readonly render: (element: React.ReactElement) => void;
  readonly unmount: () => void;
  readonly dispose: () => Promise<void>;
}

/**
 * 统一且顺序正确的 happy-dom + react-dom/client 挂载生命周期：
 * 1) 先安装 globalThis DOM 环境与 IS_REACT_ACT_ENVIRONMENT
 * 2) 再延迟加载 react / react-dom/client 并创建 root
 * 3) 自动注册 testContext.after，在测试结束时先 unmount 再关闭窗口并还原全局描述符
 */
export function mountReactDom(
  testContext: TestContext,
  options?: MountReactDomOptions,
): MountedReactDom {
  const session = installHappyDomGlobals({
    url: options?.url ?? 'http://localhost/',
    enableReactAct: true,
  });

  const container = session.document.createElement('div');
  session.document.body.appendChild(container);

  let reactRuntime: ReactRuntime | null = null;
  let externals: ReadonlyMap<string, unknown>;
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
    } finally {
      await session.restore();
    }
  };

  testContext.after(async () => {
    await dispose();
  });

  try {
    const loaded = loadReactTestRuntime();
    reactRuntime = loaded.react;
    externals = loaded.externals;

    const createdRoot = loaded.reactDomClient.createRoot(container);
    if (!isReactDomRoot(createdRoot)) {
      assert.fail(
        'react-dom/client createRoot 未返回包含 render 与 unmount 的根节点',
      );
    }
    root = createdRoot;
  } catch (cause) {
    dispose().catch(() => undefined);
    throw cause;
  }

  const react = reactRuntime;
  const mountedRoot = root;

  return {
    window: session.window,
    document: session.document,
    container,
    react,
    externals,
    act: react.act,
    createElement: react.createElement,
    render: (element: React.ReactElement): void => {
      react.act(() => {
        mountedRoot.render(element);
      });
    },
    unmount,
    dispose,
  };
}

function normalizePathForComparison(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

export function packageRootName(specifier: string): string {
  if (specifier.startsWith('@')) {
    const [scope, name] = specifier.split('/');
    return scope && name ? `${scope}/${name}` : specifier;
  }
  return specifier.split('/')[0] ?? specifier;
}

export interface BundleTestModuleOptions {
  readonly entryPoint: string;
  readonly platform?: 'browser' | 'neutral' | undefined;
  readonly external?: readonly string[] | undefined;
  readonly stubAssets?: boolean | undefined;
  readonly sourceRoot?: string | undefined;
  readonly isAllowedSourcePackage?:
    ((specifier: string) => boolean) | undefined;
}

/**
 * 使用 esbuild 在内存中打包前端测试模块：
 * - 可选将样式（.css/.woff/.woff2/@fontsource-variable/*）转为空模块、图片转为确定性占位路径
 * - 可选对 sourceRoot 内的裸包导入执行自定义白名单校验
 */
export async function bundleTestModule(
  options: BundleTestModuleOptions,
): Promise<string> {
  const plugins: Plugin[] = [];
  const stubAssets = options.stubAssets ?? true;
  const normalizedSourceRoot =
    options.sourceRoot !== undefined
      ? normalizePathForComparison(options.sourceRoot)
      : null;

  if (stubAssets || normalizedSourceRoot !== null) {
    plugins.push({
      name: 'sofa-web-test-harness',
      setup(pluginBuild) {
        if (stubAssets) {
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
        }

        if (
          normalizedSourceRoot !== null &&
          options.isAllowedSourcePackage !== undefined
        ) {
          const checkAllowed = options.isAllowedSourcePackage;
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
            if (isFromSourceRoot && !checkAllowed(args.path)) {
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
        }
      },
    });
  }

  const buildResult = await build({
    entryPoints: [resolve(options.entryPoint)],
    write: false,
    bundle: true,
    format: 'cjs',
    platform: options.platform ?? 'browser',
    jsx: 'automatic',
    external: options.external ? [...options.external] : [],
    plugins,
  });

  const output = buildResult.outputFiles[0];
  assert.ok(output, `expected bundled output for ${options.entryPoint}`);
  return output.text;
}

export interface EvaluateBundledModuleOptions<T> {
  readonly bundleText: string;
  readonly resolveExternal: (specifier: string) => unknown;
  readonly guard: (exports: unknown) => exports is T;
  readonly errorMessage?: string | undefined;
}

/**
 * 通过 vm.compileFunction + Reflect.apply 执行打包产物，
 * 并用显式类型守卫校验导出形状，消除未校验的 as 断言。
 */
export function evaluateBundledModule<T>(
  options: EvaluateBundledModuleOptions<T>,
): T {
  const compiledModuleEvaluator = compileFunction(options.bundleText, [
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
  Reflect.apply(compiledModuleEvaluator, undefined, [
    options.resolveExternal,
    moduleRecord,
    moduleRecord.exports,
  ]);

  if (!options.guard(moduleRecord.exports)) {
    assert.fail(
      options.errorMessage ??
        'bundled module exports did not match expected shape',
    );
  }
  return moduleRecord.exports;
}

export interface LoadBundledModuleOptions<T> {
  readonly entryPoint: string;
  readonly platform?: 'browser' | 'neutral' | undefined;
  readonly externals?: ReadonlyMap<string, unknown> | undefined;
  readonly resolveExternal?: ((specifier: string) => unknown) | undefined;
  readonly stubAssets?: boolean | undefined;
  readonly sourceRoot?: string | undefined;
  readonly isAllowedSourcePackage?:
    ((specifier: string) => boolean) | undefined;
  readonly guard: (exports: unknown) => exports is T;
  readonly errorMessage?: string | undefined;
}

/**
 * 一步完成前端测试模块的内存打包、外部依赖注入与类型守卫校验。
 */
export async function loadBundledModule<T>(
  options: LoadBundledModuleOptions<T>,
): Promise<T> {
  const externalMap = options.externals ?? new Map<string, unknown>();
  const bundleText = await bundleTestModule({
    entryPoint: options.entryPoint,
    platform: options.platform,
    external: [...externalMap.keys()],
    stubAssets: options.stubAssets,
    sourceRoot: options.sourceRoot,
    isAllowedSourcePackage: options.isAllowedSourcePackage,
  });

  const resolveExternal =
    options.resolveExternal ??
    ((specifier: string): unknown => {
      assert.ok(
        externalMap.has(specifier),
        `未声明的测试外部依赖: ${specifier}`,
      );
      return externalMap.get(specifier);
    });

  return evaluateBundledModule({
    bundleText,
    resolveExternal,
    guard: options.guard,
    errorMessage:
      options.errorMessage ??
      `模块 ${options.entryPoint} 导出不符合测试预期类型`,
  });
}
