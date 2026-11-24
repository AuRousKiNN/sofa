import { z } from 'zod';
import {
  acceptanceStatusSchema,
  isAttemptId,
  isRunId,
  projectKindSchema,
  runStatusSchema,
} from '../api';
import type {
  AcceptanceStatus,
  AttemptId,
  ProjectIdentity,
  RunId,
  RunStatus,
} from '../api';

export const PAGE_SIZES = [10, 25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 25;

const MAX_PAGE = 2_147_483_647;

export type RouteTarget =
  | { kind: 'runs' }
  | { kind: 'run'; runId: RunId }
  | { kind: 'attempt'; runId: RunId; attemptId: AttemptId }
  | { kind: 'not_found'; pathname: string };

export interface RunServerFilter {
  project: ProjectIdentity | null;
  checkout: string | null;
  page: number;
  pageSize: PageSize;
}

export interface RunClientFilter {
  status: RunStatus | null;
  acceptance: AcceptanceStatus | null;
  workflow: string | null;
  q: string;
}

export type QueryState =
  | {
      valid: true;
      server: RunServerFilter;
      client: RunClientFilter;
    }
  | {
      valid: false;
      issues: string[];
      server: RunServerFilter;
      client: RunClientFilter;
    };

export interface RouteState {
  pathname: string;
  search: string;
  target: RouteTarget;
  query: QueryState;
}

export const DEFAULT_SERVER_FILTER: RunServerFilter = {
  project: null,
  checkout: null,
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
};

export const DEFAULT_CLIENT_FILTER: RunClientFilter = {
  status: null,
  acceptance: null,
  workflow: null,
  q: '',
};

const ALLOWED_QUERY_KEYS = new Set([
  'projectKind',
  'project',
  'checkout',
  'page',
  'pageSize',
  'status',
  'acceptance',
  'workflow',
  'q',
]);

function isAbsolutePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value);
}

function decodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    if (!decoded.trim() || /[\0/]/.test(decoded)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function parseRouteTarget(pathname: string): RouteTarget {
  if (pathname === '/') return { kind: 'runs' };
  const match = /^\/runs\/([^/]+)(?:\/attempts\/([^/]+))?\/?$/.exec(pathname);
  if (!match) return { kind: 'not_found', pathname };

  const runId = decodeSegment(match[1] ?? '');
  if (!runId || !isRunId(runId)) return { kind: 'not_found', pathname };

  if (match[2] === undefined) {
    return { kind: 'run', runId };
  }

  const attemptId = decodeSegment(match[2]);
  if (!attemptId || !isAttemptId(attemptId)) {
    return { kind: 'not_found', pathname };
  }

  return { kind: 'attempt', runId, attemptId };
}

const rawQuerySchema = z
  .object({
    projectKind: projectKindSchema.optional(),
    project: z.string().optional(),
    checkout: z
      .string()
      .refine(
        (value) =>
          Boolean(value.trim()) &&
          !value.includes('\0') &&
          isAbsolutePath(value),
        { message: 'checkout 必须是非空绝对路径' },
      )
      .optional(),
    page: z
      .string()
      .regex(/^[1-9]\d*$/, { message: 'page 必须为正整数' })
      .refine(
        (value) => {
          const parsed = Number(value);
          return Number.isSafeInteger(parsed) && parsed <= MAX_PAGE;
        },
        { message: `page 不能超过 ${MAX_PAGE}` },
      )
      .optional(),
    pageSize: z
      .enum(['10', '25', '50', '100'], {
        message: 'pageSize 必须为 10、25、50 或 100',
      })
      .optional(),
    status: runStatusSchema.optional(),
    acceptance: acceptanceStatusSchema.optional(),
    workflow: z
      .string()
      .refine((value) => Boolean(value.trim()) && !value.includes('\0'), {
        message: 'workflow 不能为空',
      })
      .optional(),
    q: z
      .string()
      .refine((value) => !value.includes('\0'), {
        message: '搜索关键字包含非法字符',
      })
      .optional(),
  })
  .superRefine((data, ctx) => {
    const hasKind = data.projectKind !== undefined;
    const hasProject = data.project !== undefined;
    if (hasKind !== hasProject) {
      ctx.addIssue({
        code: 'custom',
        message: 'projectKind 与 project 必须成对出现',
        path: ['project'],
      });
      return;
    }
    if (!hasKind || !hasProject) return;
    const id = data.project ?? '';
    if (!id || id.includes('\0')) {
      ctx.addIssue({
        code: 'custom',
        message: 'project 不能为空',
        path: ['project'],
      });
      return;
    }
    if (data.projectKind === 'explicit' && id.trim() !== id) {
      ctx.addIssue({
        code: 'custom',
        message: '显式项目标识不能包含首尾空白',
        path: ['project'],
      });
    }
    if (data.projectKind === 'checkout' && !isAbsolutePath(id)) {
      ctx.addIssue({
        code: 'custom',
        message: '工作区项目标识必须是绝对路径',
        path: ['project'],
      });
    }
  });

function toPageSize(raw: string | undefined): PageSize {
  switch (raw) {
    case '10':
      return 10;
    case '50':
      return 50;
    case '100':
      return 100;
    case '25':
    default:
      return DEFAULT_PAGE_SIZE;
  }
}

export function parseQueryState(search: string): QueryState {
  const params = new URLSearchParams(search);
  const issues: string[] = [];
  const rawRecord: Record<string, string> = {};

  for (const key of new Set(params.keys())) {
    if (!ALLOWED_QUERY_KEYS.has(key)) {
      issues.push(`不支持的查询参数：${key}`);
      continue;
    }
    const values = params.getAll(key);
    if (values.length > 1) {
      issues.push(`重复的查询参数：${key}`);
      continue;
    }
    const first = values[0];
    if (first !== undefined) {
      rawRecord[key] = first;
    }
  }

  if (issues.length > 0) {
    return {
      valid: false,
      issues,
      server: DEFAULT_SERVER_FILTER,
      client: DEFAULT_CLIENT_FILTER,
    };
  }

  const parsed = rawQuerySchema.safeParse(rawRecord);
  if (!parsed.success) {
    return {
      valid: false,
      issues: parsed.error.issues.map((issue) => issue.message),
      server: DEFAULT_SERVER_FILTER,
      client: DEFAULT_CLIENT_FILTER,
    };
  }

  const data = parsed.data;
  const project: ProjectIdentity | null =
    data.projectKind && data.project !== undefined
      ? { kind: data.projectKind, id: data.project }
      : null;

  return {
    valid: true,
    server: {
      project,
      checkout: data.checkout ?? null,
      page: data.page ? Number(data.page) : 1,
      pageSize: toPageSize(data.pageSize),
    },
    client: {
      status: data.status ?? null,
      acceptance: data.acceptance ?? null,
      workflow: data.workflow ?? null,
      q: data.q ?? '',
    },
  };
}

export function parseLocation(pathname: string, search: string): RouteState {
  return {
    pathname,
    search,
    target: parseRouteTarget(pathname),
    query: parseQueryState(search),
  };
}

export interface BuildHrefOptions {
  query?: QueryState;
  server?: Partial<RunServerFilter>;
  client?: Partial<RunClientFilter>;
  resetQuery?: boolean;
}

export function buildHref(
  target: RouteTarget,
  options?: BuildHrefOptions,
): string {
  let pathname: string;
  switch (target.kind) {
    case 'runs':
      pathname = '/';
      break;
    case 'run':
      pathname = `/runs/${encodeURIComponent(target.runId)}`;
      break;
    case 'attempt':
      pathname = `/runs/${encodeURIComponent(target.runId)}/attempts/${encodeURIComponent(target.attemptId)}`;
      break;
    case 'not_found':
      pathname = target.pathname;
      break;
  }

  const baseServer =
    !options?.resetQuery && options?.query?.valid
      ? options.query.server
      : DEFAULT_SERVER_FILTER;
  const baseClient =
    !options?.resetQuery && options?.query?.valid
      ? options.query.client
      : DEFAULT_CLIENT_FILTER;

  const server: RunServerFilter = {
    ...baseServer,
    ...options?.server,
  };
  const client: RunClientFilter = {
    ...baseClient,
    ...options?.client,
  };

  const search = new URLSearchParams();
  if (server.project) {
    search.set('projectKind', server.project.kind);
    search.set('project', server.project.id);
  }
  if (server.checkout !== null) {
    search.set('checkout', server.checkout);
  }
  if (server.page > 1) {
    search.set('page', String(server.page));
  }
  if (server.pageSize !== DEFAULT_PAGE_SIZE) {
    search.set('pageSize', String(server.pageSize));
  }
  if (client.status !== null) {
    search.set('status', client.status);
  }
  if (client.acceptance !== null) {
    search.set('acceptance', client.acceptance);
  }
  if (client.workflow !== null) {
    search.set('workflow', client.workflow);
  }
  if (client.q !== '') {
    search.set('q', client.q);
  }

  return search.size > 0 ? `${pathname}?${search.toString()}` : pathname;
}
