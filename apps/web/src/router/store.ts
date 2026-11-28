import { useCallback, useSyncExternalStore } from 'react';
import {
  buildHref,
  DEFAULT_CLIENT_FILTER,
  DEFAULT_SERVER_FILTER,
  parseLocation,
} from './location';
import type { BuildHrefOptions, RouteState, RouteTarget } from './location';

const listeners = new Set<() => void>();

let cachedKey = '';
let cachedSnapshot: RouteState = {
  pathname: '/',
  search: '',
  target: { kind: 'runs' },
  query: {
    valid: true,
    server: DEFAULT_SERVER_FILTER,
    client: DEFAULT_CLIENT_FILTER,
  },
};

function readSnapshot(): RouteState {
  if (typeof window === 'undefined') return cachedSnapshot;
  const pathname = window.location.pathname;
  const search = window.location.search;
  const key = `${pathname}${search}`;
  if (key !== cachedKey) {
    cachedKey = key;
    cachedSnapshot = parseLocation(pathname, search);
  }
  return cachedSnapshot;
}

function getServerSnapshot(): RouteState {
  return cachedSnapshot;
}

function notifySubscribers(): void {
  readSnapshot();
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window !== 'undefined' && listeners.size === 1) {
    window.addEventListener('popstate', notifySubscribers);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined' && listeners.size === 0) {
      window.removeEventListener('popstate', notifySubscribers);
    }
  };
}

export function pushHistory(href: string): void {
  if (typeof window === 'undefined') return;
  const current = `${window.location.pathname}${window.location.search}`;
  if (current === href) return;
  window.history.pushState(null, '', href);
  notifySubscribers();
}

export function replaceHistory(href: string): void {
  if (typeof window === 'undefined') return;
  const current = `${window.location.pathname}${window.location.search}`;
  if (current === href) return;
  window.history.replaceState(null, '', href);
  notifySubscribers();
}

export type ReplacePreservingQueryOptions = Omit<
  BuildHrefOptions,
  'query' | 'resetQuery'
>;

/**
 * 以 replaceState 切换路由并保留当前已校验的查询参数：
 * 若当前 URL 存在非法查询参数（valid === false），直接 no-op，
 * 从底层杜绝自动聚焦或搜索词同步等调用洗掉非法参数与 400 错误横幅。
 */
export function replaceTargetPreservingQuery(
  target: RouteTarget,
  options?: ReplacePreservingQueryOptions,
): void {
  const snapshot = readSnapshot();
  if (!snapshot.query.valid) return;
  replaceHistory(
    buildHref(target, {
      ...options,
      query: snapshot.query,
    }),
  );
}

/**
 * 显式清理全部查询参数并以 replaceState 跳转至目标路由（如「重置为首页」）。
 */
export function resetQueryTo(target: RouteTarget): void {
  replaceHistory(buildHref(target, { resetQuery: true }));
}

export interface RouterHandle {
  route: RouteState;
  hrefFor: (
    target: RouteTarget,
    options?: Omit<BuildHrefOptions, 'query'>,
  ) => string;
  push: (href: string) => void;
  replaceTargetPreservingQuery: (
    target: RouteTarget,
    options?: ReplacePreservingQueryOptions,
  ) => void;
  resetQueryTo: (target: RouteTarget) => void;
}

export function useRouter(): RouterHandle {
  const route = useSyncExternalStore(
    subscribe,
    readSnapshot,
    getServerSnapshot,
  );

  const hrefFor = useCallback(
    (target: RouteTarget, options?: Omit<BuildHrefOptions, 'query'>) =>
      buildHref(target, { ...options, query: route.query }),
    [route.query],
  );

  return {
    route,
    hrefFor,
    push: pushHistory,
    replaceTargetPreservingQuery,
    resetQueryTo,
  };
}
