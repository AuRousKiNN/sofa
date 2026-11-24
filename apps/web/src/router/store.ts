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

export interface RouterHandle {
  route: RouteState;
  hrefFor: (
    target: RouteTarget,
    options?: Omit<BuildHrefOptions, 'query'>,
  ) => string;
  push: (href: string) => void;
  replace: (href: string) => void;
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
    replace: replaceHistory,
  };
}
