import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { openDatabase } from '../storage/index.js';
import type { StorageDatabase } from '../storage/index.js';
import { saveIdentity } from './repository.js';
import { ProjectError } from './types.js';

function absent(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}
function inspect(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (absent(error)) return undefined;
    throw error;
  }
}
export function installationConflicts(
  installation: string,
  exclude: string,
): string[] {
  const conflicts: string[] = [];
  for (const [path, kind] of [
    [installation, 'directory'],
    [join(installation, 'workflows'), 'directory'],
    [join(installation, 'indexes'), 'directory'],
    [join(installation, 'project.db'), 'file'],
    [dirname(exclude), 'directory'],
    [exclude, 'file'],
  ] as const) {
    const entry = inspect(path);
    if (
      entry &&
      (entry.isSymbolicLink() ||
        (kind === 'directory' ? !entry.isDirectory() : !entry.isFile()))
    )
      conflicts.push(path);
  }
  if (!inspect(join(installation, 'project.db')))
    for (const suffix of ['-wal', '-shm'])
      if (inspect(join(installation, `project.db${suffix}`)))
        conflicts.push(join(installation, `project.db${suffix}`));
  for (const name of [
    'config.json',
    'config.toml',
    'config.yaml',
    'config.yml',
  ]) {
    const path = join(installation, name);
    if (inspect(path)) conflicts.push(path);
  }
  return conflicts;
}
export function directory(path: string): void {
  const entry = inspect(path);
  if (!entry) mkdirSync(path, { recursive: true });
  const actual = lstatSync(path);
  if (!actual.isDirectory() || actual.isSymbolicLink())
    throw new ProjectError('file-conflict', [path], '必要目录与用户文件冲突');
}
export function exists(path: string): boolean {
  return inspect(path) !== undefined;
}
export function openProject(path: string): StorageDatabase {
  const entry = inspect(path);
  if (!entry?.isFile() || entry.isSymbolicLink() || entry.size === 0)
    throw new ProjectError(
      'installation-invalid',
      [path],
      '缺少可识别的项目库；拒绝覆盖同名文件',
    );
  return openDatabase({
    scope: 'project',
    path,
    create: false,
    busyTimeoutMs: 5000,
  });
}
/** 完整 schema 与身份先落在自有临时库，关闭 WAL 后以硬链接排他发布。
 * 只有获胜者的身份对外可见；已有 project.db 永不被覆盖。 */
export function createProject(
  path: string,
  commonDirectory: string,
  recoveredProjectId?: string,
): StorageDatabase {
  if (exists(path)) return openProject(path);
  directory(dirname(path));
  const temporary = join(dirname(path), `.project-${randomUUID()}.db`);
  try {
    const database = openDatabase({ scope: 'project', path: temporary });
    try {
      saveIdentity(database, commonDirectory, 'init', recoveredProjectId);
    } finally {
      database.close();
    }
    try {
      linkSync(temporary, path);
    } catch (error) {
      if (!(
        error instanceof Error &&
        'code' in error &&
        error.code === 'EEXIST'
      ))
        throw error;
    }
  } finally {
    for (const suffix of ['', '-wal', '-shm'])
      rmSync(`${temporary}${suffix}`, { force: true });
  }
  return openProject(path);
}
export function excludeInstallation(path: string): void {
  directory(dirname(path));
  const entry = inspect(path);
  if (entry && (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1))
    throw new ProjectError(
      'file-conflict',
      [path],
      'Git 排除文件不是独立普通文件',
    );
  const contents = entry ? readFileSync(path, 'utf8') : '';
  if (contents.trimEnd().endsWith('\n/.sofa/') || contents.trim() === '/.sofa/')
    return;
  // 一次 append 保留用户内容；并发重复添加同一排除规则不改变语义。
  appendFileSync(path, '\n/.sofa/\n');
}
