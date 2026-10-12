import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { WorkspacePermissionError } from './types.js';
import type {
  WorkspaceProtection,
  WorkspaceProtectionOptions,
  WorkspaceRestoration,
} from './types.js';

type State = {
  readonly kind:
    'missing' | 'file' | 'directory' | 'symlink' | 'other' | 'blocked';
  readonly mode: number;
  readonly content: string;
};
const missing: State = { kind: 'missing', mode: 0, content: '' };
function absent(error: unknown) {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}
function within(path: string, root: string) {
  return (
    path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
  );
}
function pattern(value: string) {
  if (
    !value ||
    isAbsolute(value) ||
    value.includes('\\') ||
    value.includes('\0') ||
    value.split('/').some((part) => part === '..' || part === '.')
  )
    throw new TypeError(`不安全的工作区路径模式：${value}`);
  const directory = value.endsWith('/');
  const normalized = value.replace(/\/+$/, '');
  if (!normalized) throw new TypeError('路径模式不能为空');
  let source = '';
  for (let i = 0; i < normalized.length; i++) {
    const char = normalized[i];
    if (char === '*' && normalized[i + 1] === '*') {
      source += '.*';
      i++;
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return {
    value: normalized,
    directory,
    regex: new RegExp(`^${source}${directory ? '(?:/.*)?' : ''}$`),
  };
}
function equal(a: State, b: State) {
  return a.kind === b.kind && a.mode === b.mode && a.content === b.content;
}
/** 不穿过被替换的父符号链接，也不读取非普通文件（例如 FIFO）。 */
async function state(path: string, save?: string): Promise<State> {
  for (
    let parent = dirname(path);
    parent !== dirname(parent);
    parent = dirname(parent)
  ) {
    try {
      const info = await lstat(parent);
      if (!info.isDirectory())
        return { kind: 'blocked', mode: 0, content: parent };
    } catch (error) {
      if (absent(error)) return missing;
      throw error;
    }
  }
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (absent(error)) return missing;
    throw error;
  }
  const mode = info.mode & 0o7777;
  if (info.isSymbolicLink())
    return { kind: 'symlink', mode, content: await readlink(path) };
  if (info.isDirectory()) return { kind: 'directory', mode, content: '' };
  if (!info.isFile())
    return { kind: 'other', mode, content: `${info.mode}:${info.size}` };
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const observed = await handle.stat();
    if (!observed.isFile()) throw new Error(`快照期间文件形态改变：${path}`);
    const bytes = await handle.readFile();
    if (save) await writeFile(save, bytes, { mode: 0o600, flag: 'wx' });
    return {
      kind: 'file',
      mode: observed.mode & 0o7777,
      content: createHash('sha256').update(bytes).digest('hex'),
    };
  } finally {
    await handle.close();
  }
}
/** 统一初始父目录别名，保留叶节点本身的符号链接形态。 */
async function location(path: string): Promise<string> {
  if (!isAbsolute(path) || path.includes('\0'))
    throw new TypeError('保护路径必须是绝对路径');
  const parent = dirname(resolve(path));
  try {
    return join(await realpath(parent), relative(parent, resolve(path)));
  } catch (error) {
    if (!absent(error) || parent === dirname(parent)) throw error;
    return join(await location(parent), relative(parent, resolve(path)));
  }
}

/** 仅内部竞态测试使用同步点，业务 Interface 不暴露恢复时序控制。 */
export interface ProtectionHooks {
  beforeRestore?(path: string): Promise<void>;
}
export async function createProtection(
  input: WorkspaceProtectionOptions,
  git: (args: readonly string[]) => Promise<string>,
  hooks: ProtectionHooks = {},
): Promise<WorkspaceProtection> {
  const root = await realpath(input.workspacePath);
  const writes = input.writes?.map(pattern) ?? null;
  const protectedFiles = input.protectedFiles.map(pattern);
  const readonlyPatterns = (input.readonlyPatterns ?? []).map(pattern);
  const readonlyPaths = await Promise.all(
    (input.readonlyPaths ?? []).map(location),
  );
  const protectedPaths = await Promise.all(
    (input.protectedPaths ?? []).map(location),
  );
  const writablePaths = await Promise.all(
    (input.writablePaths ?? []).map(location),
  );
  const scope = input.writeScope
    ? { ...input.writeScope, path: await location(input.writeScope.path) }
    : undefined;
  // Git 元数据没有业务写入许可；不通过报告、scope 或配置扩张到 .git。
  for (const path of [...writablePaths, ...(scope ? [scope.path] : [])]) {
    if (
      path === root ||
      within(path, join(root, '.git')) ||
      within(join(root, '.git'), path)
    )
      throw new TypeError('写入例外不能覆盖工作区根或 Git 元数据');
  }
  const rawIndex = (
    await git(['rev-parse', '--path-format=absolute', '--git-path', 'index'])
  ).trimEnd();
  const indexPath = await location(rawIndex);
  const backup = await mkdtemp(
    join(await realpath(tmpdir()), 'sofa-permissions-'),
  );
  const before = new Map<string, State>();
  const backups = new Map<string, string>();
  let indexBefore: State;
  let closed = false,
    checking = false;
  const history: WorkspaceRestoration[] = [];
  const conflicts = new Set<string>();
  const restoredDirectories = new Set<string>();
  const allChanged = new Set<string>();
  const explicit = [
    ...readonlyPaths,
    ...protectedPaths,
    ...writablePaths,
    ...(scope ? [scope.path] : []),
  ];
  function label(path: string) {
    return path === indexPath
      ? '@git-index'
      : within(path, root)
        ? relative(root, path).split(sep).join('/')
        : path;
  }
  async function walk(path: string, paths: Set<string>) {
    if (within(path, join(root, '.git'))) return;
    paths.add(path);
    const current = await state(path);
    if (current.kind === 'directory')
      for (const name of await readdir(path))
        await walk(join(path, name), paths);
  }
  async function candidates() {
    const paths = new Set<string>(before.keys());
    const listed = await git([
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
    ]);
    for (const name of listed.split('\0')) {
      if (!name) continue;
      const path = resolve(root, name);
      if (!within(path, root) || path === root)
        throw new Error('Git 返回了工作区外路径');
      paths.add(path);
      // 已跟踪文件变成目录时也核对新子项，避免恢复时删除未观察的数据。
      if ((await state(path)).kind === 'directory') await walk(path, paths);
    }
    for (const path of explicit) await walk(path, paths);
    for (const item of [...protectedFiles, ...readonlyPatterns]) {
      const parts = item.value.split('/');
      const wildcard = parts.findIndex((part) => /[*?]/.test(part));
      if (wildcard === -1) {
        const path = join(root, item.value);
        if (item.directory) await walk(path, paths);
        else paths.add(path);
      } else {
        const base = join(root, ...parts.slice(0, wildcard));
        const matches = new Set<string>();
        await walk(base, matches);
        for (const path of matches)
          if (item.regex.test(label(path))) paths.add(path);
      }
    }
    for (const path of [...paths]) {
      if (!within(path, root)) continue;
      for (
        let parent = dirname(path);
        parent !== root && within(parent, root);
        parent = dirname(parent)
      )
        paths.add(parent);
    }
    return [...paths].sort();
  }
  function scopeAllows(path: string) {
    return (
      scope &&
      (path === scope.path ||
        (scope.kind === 'directory' && within(path, scope.path)))
    );
  }
  function reason(path: string, observed: State): string | null {
    if (path === indexPath || within(path, join(root, '.git')))
      return 'Git index 与元数据由宿主维护';
    if (
      readonlyPaths.some((item) => within(path, item)) ||
      readonlyPatterns.some((item) => item.regex.test(label(path)))
    )
      return '绑定输入只读';
    // 本机目录内仅明确的报告、交接例外可写；输入只读仍优先。
    if (writablePaths.some((item) => within(path, item))) return null;
    if (
      observed.kind === 'directory' &&
      (before.get(path) ?? missing).kind === 'missing' &&
      [...writablePaths, ...(scope ? [scope.path] : [])].some((item) =>
        within(item, path),
      )
    )
      return null;
    if (protectedPaths.some((item) => within(path, item))) {
      if (scopeAllows(path)) return null;
      return '共享安装或本机运行资料受保护';
    }
    if (scope) return scopeAllows(path) ? null : '超出宿主绑定范围';
    if (!within(path, root)) return '未授权工作区外写入';
    const name = label(path);
    if (writes?.some((item) => item.regex.test(name))) return null;
    if (protectedFiles.some((item) => item.regex.test(name)))
      return '配置保护文件';
    return writes === null ? null : '超出角色写入白名单';
  }
  async function restore(
    path: string,
    observed: State,
    original: State,
    why: string,
  ): Promise<WorkspaceRestoration> {
    const result = (
      status: WorkspaceRestoration['status'],
      cause: unknown = null,
    ) => ({ path: label(path), reason: why, status, cause });
    if (conflicts.has(path)) return result('conflict');
    try {
      await hooks.beforeRestore?.(path);
      // 仅接受本次恢复父目录造成的 blocked→missing；外部新增内容仍冲突。
      const expected =
        observed.kind === 'blocked' && restoredDirectories.has(observed.content)
          ? missing
          : observed;
      if (!equal(await state(path), expected)) {
        conflicts.add(path);
        return result('conflict');
      }
      if (
        expected.kind === 'blocked' ||
        original.kind === 'other' ||
        original.kind === 'blocked'
      )
        throw new Error('无法安全恢复父路径或非普通文件');
      if (original.kind === 'directory' && observed.kind === 'directory') {
        // chmod 使用实际打开的目录，避免覆盖并发替换的符号链接目标。
        const handle = await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        try {
          await handle.chmod(original.mode);
        } finally {
          await handle.close();
        }
        return result('restored');
      }
      if (expected.kind === 'directory')
        await rmdir(path); // 新增外部子项会使恢复失败；不递归删除。
      else if (expected.kind !== 'missing') await unlink(path);
      if (original.kind === 'missing') return result('removed');
      if (original.kind === 'directory') {
        await mkdir(path, { mode: original.mode });
        const handle = await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        try {
          await handle.chmod(original.mode);
        } finally {
          await handle.close();
        }
        restoredDirectories.add(path);
      } else if (original.kind === 'symlink')
        await symlink(original.content, path);
      else {
        const name = backups.get(path);
        if (!name) throw new Error('缺少快照备份');
        const handle = await open(
          path,
          constants.O_WRONLY |
            constants.O_CREAT |
            constants.O_EXCL |
            constants.O_NOFOLLOW,
          original.mode,
        );
        try {
          await handle.writeFile(await readFile(name));
          await handle.chmod(original.mode);
        } finally {
          await handle.close();
        }
      }
      return result('restored');
    } catch (cause) {
      conflicts.add(path);
      return result('failed', cause);
    }
  }
  try {
    if (within(backup, root)) throw new Error('权限备份必须位于业务工作区之外');
    for (const path of await candidates()) {
      const name = join(backup, String(backups.size));
      const saved = await state(path, name);
      before.set(path, saved);
      if (saved.kind === 'file') backups.set(path, name);
    }
    const name = join(backup, 'git-index');
    indexBefore = await state(indexPath, name);
    if (indexBefore.kind === 'file') backups.set(indexPath, name);
  } catch (error) {
    try {
      await rm(backup, { recursive: true, force: true });
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], '权限快照及清理失败', {
        cause: cleanup,
      });
    }
    throw error;
  }
  return {
    async check() {
      if (closed || checking) throw new Error('权限快照已关闭或正在核查');
      checking = true;
      restoredDirectories.clear();
      try {
        // 先恢复 index，Git 才能安全枚举被暂存或损坏 index 隐藏的业务路径。
        const observedIndex = await state(indexPath);
        if (!equal(indexBefore, observedIndex)) {
          allChanged.add('@git-index');
          history.push(
            await restore(
              indexPath,
              observedIndex,
              indexBefore,
              'Git index 由宿主维护',
            ),
          );
        }
        const current = new Map<string, State>();
        for (const path of await candidates())
          current.set(path, await state(path));
        const violations: {
          path: string;
          observed: State;
          original: State;
          why: string;
        }[] = [];
        for (const [path, observed] of current) {
          const original = before.get(path) ?? missing;
          if (equal(original, observed)) continue;
          allChanged.add(label(path));
          const why = reason(path, observed);
          if (why) violations.push({ path, observed, original, why });
        }
        // 恢复原目录后再恢复子文件；删除新子项后才移除新目录。
        violations.sort((a, b) => {
          const rank = (item: typeof a) =>
            item.original.kind === 'directory'
              ? 0
              : item.original.kind === 'missing'
                ? 1
                : 2;
          return (
            rank(a) - rank(b) ||
            (rank(a) === 1
              ? b.path.length - a.path.length
              : a.path.length - b.path.length)
          );
        });
        for (const item of violations)
          history.push(
            await restore(item.path, item.observed, item.original, item.why),
          );
        if (history.length)
          throw new WorkspacePermissionError([...allChanged].sort(), [
            ...history,
          ]);
        return [...allChanged].sort();
      } catch (error) {
        if (history.length && !(error instanceof WorkspacePermissionError))
          throw new AggregateError(
            [
              new WorkspacePermissionError([...allChanged].sort(), [
                ...history,
              ]),
              error,
            ],
            '权限核查与恢复失败',
            { cause: error },
          );
        throw error;
      } finally {
        checking = false;
      }
    },
    async close() {
      if (closed) return;
      if (checking) throw new Error('不能在权限核查过程中清理快照');
      await rm(backup, { recursive: true, force: true });
      closed = true;
    },
  };
}
