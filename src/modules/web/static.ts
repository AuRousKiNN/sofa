import { readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { extname, resolve, sep } from 'node:path';

const resourceRoot = fileURLToPath(new URL('../../web/', import.meta.url));
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};
/** 只暴露发布资源与三种页面路由；API 和未知文件不做 SPA 回退。 */
export function serveStatic(
  pathname: string,
  response: ServerResponse,
): boolean {
  const page =
    pathname === '/' ||
    /^\/runs\/[^/]+(?:\/attempts\/[^/]+)?\/?$/.test(pathname);
  if (
    !page &&
    !pathname.startsWith('/assets/') &&
    !pathname.startsWith('/models/') &&
    pathname !== '/favicon.png' &&
    pathname !== '/logo.svg'
  )
    return false;
  let file: string;
  try {
    file = resolve(
      resourceRoot,
      page ? 'index.html' : `.${decodeURIComponent(pathname)}`,
    );
  } catch {
    return false;
  }
  if (!file.startsWith(resolve(resourceRoot) + sep) || !mime[extname(file)])
    return false;
  let content: Buffer;
  try {
    content = readFileSync(file);
  } catch {
    return false;
  }
  response.writeHead(200, {
    'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  });
  response.end(content);
  return true;
}
