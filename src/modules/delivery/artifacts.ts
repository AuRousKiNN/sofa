import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { PlanningContext } from './types.js';

export function absent(cause: unknown): boolean {
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';
}
export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
/** 按组件检查，从执行工作树根开始；不穿过符号链接或非目录父节点。 */
export async function ordinary(
  root: string,
  path: string,
): Promise<'file' | 'directory' | null> {
  if (path !== root && !path.startsWith(root + '/'))
    throw new Error('规格资料必须属于执行工作树');
  if (path !== root && (await ordinary(root, dirname(path))) !== 'directory')
    return null;
  let stat;
  try {
    stat = await lstat(path);
  } catch (cause) {
    if (absent(cause)) return null;
    throw cause;
  }
  if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()))
    throw new Error(`规格资料不能使用链接或特殊文件：${path}`);
  if (stat.isDirectory()) return 'directory';
  return 'file';
}
export async function read(root: string, path: string): Promise<string | null> {
  const kind = await ordinary(root, path);
  if (kind === null) return null;
  if (kind !== 'file') throw new Error(`规格资料必须是普通文件：${path}`);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error(`规格资料不能使用特殊文件或硬链接：${path}`);
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}
/** 只读取本合同所需的 revision 标量，不解释其他 YAML 业务元数据。 */
export function revision(text: string): number {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  const fields = front
    ?.split(/\r?\n/)
    .filter((line) => /^revision\s*:/.test(line));
  const scalar =
    fields?.length === 1
      ? /^revision: *([1-9][0-9]*) *(?:#.*)?$/.exec(fields[0] ?? '')?.[1]
      : undefined;
  const result = Number(scalar);
  if (!Number.isSafeInteger(result) || result < 1)
    throw new Error('规格 YAML frontmatter 需要唯一的正整数 revision 标量');
  return result;
}
/** 临时文件与目标同目录，发布前核对原内容；角色快照之外执行。 */
export async function replace(
  context: Pick<PlanningContext, 'workspacePath' | 'signal'>,
  path: string,
  before: string | null,
  after: string,
): Promise<void> {
  context.signal.throwIfAborted();
  const actual = await read(context.workspacePath, path);
  if (actual === after) return;
  if (actual !== before)
    throw new Error(`概览或索引在绑定后改变，拒绝覆盖：${path}`);
  const temp = join(dirname(path), '.sofa-' + randomUUID());
  let failure: { cause: unknown } | undefined;
  try {
    const file = await open(temp, 'wx', 0o644);
    try {
      await file.writeFile(after, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    context.signal.throwIfAborted();
    if ((await read(context.workspacePath, path)) !== before)
      throw new Error(`发布前发现文档冲突：${path}`);
    await rename(temp, path);
  } catch (cause) {
    failure = { cause };
  }
  try {
    await unlink(temp);
  } catch (cause) {
    if (!absent(cause)) {
      if (failure)
        throw new AggregateError(
          [failure.cause, cause],
          '文档发布及临时文件收尾失败',
          { cause },
        );
      throw cause;
    }
  }
  if (failure) throw failure.cause;
}

/** 驱动包装错误时，登记诊断同时保留原始原因。完整结构仍由运行事实保存。 */
export function publicationError(cause: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  while (!seen.has(cause)) {
    seen.add(cause);
    parts.push(cause instanceof Error ? cause.message : String(cause));
    if (!(cause instanceof Error) || cause.cause === undefined) break;
    cause = cause.cause;
  }
  return parts.join('；原因：');
}
