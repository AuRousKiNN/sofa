import { serveStatic } from './static.js';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import { isAbsolute, resolve } from 'node:path';
import {
  openHistoryReader,
  errorDetails,
  HistoryQueryError,
  validateLogRange,
} from '../history/index.js';
import type { HistoryReader, ProjectIdentity } from '../history/index.js';

class QueryError extends Error {}
function integer(value: string | null, fallback: number, max: number): number {
  if (value === null) return fallback;
  if (
    !/^[1-9]\d*$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) > max
  )
    throw new QueryError(`分页参数必须为 1–${max} 的整数`);
  return Number(value);
}
function parameters(search: URLSearchParams, allowed: string[]) {
  for (const key of search.keys()) {
    if (!allowed.includes(key) || search.getAll(key).length !== 1)
      throw new QueryError(`未知或重复查询参数：${key}`);
  }
}
function projectFilter(search: URLSearchParams): ProjectIdentity | undefined {
  const kind = search.get('projectKind');
  const id = search.get('project');
  if (kind === null && id === null) return undefined;
  if (
    (kind !== 'explicit' && kind !== 'checkout') ||
    id === null ||
    !id ||
    (kind === 'explicit' && id.trim() !== id) ||
    id.includes('\0') ||
    (kind === 'checkout' && !isAbsolute(id))
  )
    throw new QueryError('项目身份必须同时包含有效的 projectKind 和 project');
  return { kind, id };
}
function send(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(value));
}
/** 本服务独占查询连接与监听；signal 只停止观测服务。 */
export async function serveHistory(options: {
  databasePath: string;
  port: number;
  signal: AbortSignal;
  ready: (url: string) => void;
}): Promise<void> {
  options.signal.throwIfAborted();
  let history: HistoryReader | undefined;
  const server = createServer((request, response) => {
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      send(response, 405, {
        error: { code: 'method_not_allowed', message: '只支持 GET 查询' },
      });
      return;
    }
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (serveStatic(url.pathname, response)) return;
      const match =
        /^\/api\/runs\/([^/]+)(\/(?:events|logs)|\/attempts\/([^/]+))?$/.exec(
          url.pathname,
        );
      const projectQuery = url.pathname === '/api/projects';
      const eventQuery = match?.[2] === '/events';
      const logQuery = match?.[2] === '/logs';
      const attemptPath = match?.[3];
      if (url.pathname !== '/api/runs' && !projectQuery && !match) {
        send(response, 404, {
          error: { code: 'not_found', message: '查询接口不存在' },
        });
        return;
      }
      let page = 1,
        pageSize = 10,
        checkout: string | undefined;
      let project: ProjectIdentity | undefined;
      let after = 0,
        limit = 50,
        attemptId: string | undefined;
      let command: string | null = null;
      let stream = 'stdout',
        offset = 0,
        logLimit = 65536;
      if (projectQuery) {
        parameters(url.searchParams, []);
      } else if (!match) {
        parameters(url.searchParams, [
          'page',
          'pageSize',
          'checkout',
          'projectKind',
          'project',
        ]);
        project = projectFilter(url.searchParams);
        page = integer(url.searchParams.get('page'), 1, 2147483647);
        pageSize = integer(url.searchParams.get('pageSize'), 10, 100);
        const filter = url.searchParams.get('checkout');
        if (filter !== null) {
          if (!filter.trim() || filter.includes('\0') || !isAbsolute(filter))
            throw new QueryError('checkout 必须是非空绝对路径');
          checkout = resolve(filter);
        }
      } else if (eventQuery) {
        parameters(url.searchParams, ['after', 'limit', 'attemptId']);
        const cursor = url.searchParams.get('after');
        after =
          cursor === '0' ? 0 : integer(cursor, 0, Number.MAX_SAFE_INTEGER);
        limit = integer(url.searchParams.get('limit'), 50, 100);
        const attempt = url.searchParams.get('attemptId');
        if (attempt !== null) {
          if (!attempt.trim() || /[\0/]/.test(attempt))
            throw new QueryError('尝试 ID 无效');
          attemptId = attempt;
        }
      } else if (logQuery) {
        parameters(url.searchParams, ['command', 'stream', 'offset', 'limit']);
        command = url.searchParams.get('command');
        if (command !== null && !command.trim())
          throw new QueryError('命令 ID 无效');
        stream = url.searchParams.get('stream') ?? 'stdout';
        const value = url.searchParams.get('offset');
        offset = value === '0' ? 0 : integer(value, 0, Number.MAX_SAFE_INTEGER);
        logLimit = integer(url.searchParams.get('limit'), 65536, 1048576);
        validateLogRange({ stream, offset, limit: logLimit });
      } else parameters(url.searchParams, []);
      let id: string | undefined;
      if (match) {
        try {
          id = decodeURIComponent(match[1] ?? '');
        } catch {
          throw new QueryError('运行 ID 编码无效');
        }
        if (!id.trim() || /[\0/]/.test(id))
          throw new QueryError('运行 ID 无效');
      }
      let selectedAttempt: string | undefined;
      if (attemptPath !== undefined) {
        try {
          selectedAttempt = decodeURIComponent(attemptPath);
        } catch {
          throw new QueryError('尝试 ID 编码无效');
        }
        if (!selectedAttempt.trim() || /[\0/]/.test(selectedAttempt))
          throw new QueryError('尝试 ID 无效');
      }
      // 缺库时保持服务可用；后续执行建立数据库后，同一服务可再次查询。
      if (!history) {
        try {
          history = openHistoryReader(options.databasePath);
        } catch (cause) {
          send(response, 503, {
            error: {
              code: 'history_unavailable',
              message: `运行数据库不可用：${errorDetails(cause)}`,
            },
          });
          return;
        }
      }
      if (projectQuery) {
        send(response, 200, { projects: history.projects() });
      } else if (id !== undefined && selectedAttempt !== undefined) {
        send(response, 200, history.attempt(id, selectedAttempt));
      } else if (id !== undefined && logQuery) {
        if (command === null)
          send(response, 200, { commands: history.logCommands(id) });
        else {
          const bytes = history.readLog(id, {
            command,
            stream,
            offset,
            limit: logLimit,
          });
          send(response, 200, {
            command,
            stream,
            offset,
            bytesRead: bytes.length,
            nextOffset: offset + bytes.length,
            text: bytes.toString('utf8'),
          });
        }
      } else if (id !== undefined) {
        const detail = eventQuery
          ? history.events(id, {
              after,
              limit,
              ...(attemptId === undefined ? {} : { attemptId }),
            })
          : history.detail(id);
        if (!detail)
          send(response, 404, {
            error: { code: 'run_not_found', message: `运行不存在：${id}` },
          });
        else send(response, 200, detail);
      } else
        send(
          response,
          200,
          history.page({
            page,
            pageSize,
            ...(checkout === undefined ? {} : { checkout }),
            ...(project === undefined ? {} : { project }),
          }),
        );
    } catch (cause) {
      send(
        response,
        cause instanceof HistoryQueryError
          ? cause.code.endsWith('_not_found')
            ? 404
            : 400
          : cause instanceof QueryError
            ? 400
            : 500,
        {
          error: {
            code:
              cause instanceof HistoryQueryError
                ? cause.code
                : cause instanceof QueryError
                  ? 'invalid_query'
                  : 'query_failed',
            message: errorDetails(cause),
          },
        },
      );
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.once('close', resolve);
      server.once('listening', () => {
        const address = server.address();
        if (address && typeof address !== 'string')
          options.ready(`http://127.0.0.1:${address.port}`);
      });
      server.listen({
        host: '127.0.0.1',
        port: options.port,
        signal: options.signal,
      });
    });
  } finally {
    server.closeAllConnections();
    if (server.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
    history?.close();
  }
}
