import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

type Entry =
  | { kind: 'directory'; mode: number }
  | { kind: 'file'; mode: number; content: string };
type Tree = Record<string, Entry>;
function absent(cause: unknown): boolean {
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';
}
/** 不跟随链接，避免保护与恢复意外访问 checkout 外部。 */
export function safePath(checkout: string, path: string): string {
  const absolute = resolve(checkout, path),
    tail = relative(checkout, absolute);
  if (tail === '..' || tail.startsWith('../'))
    throw new Error(`路径超出 checkout：${path}`);
  let current = checkout;
  for (const part of tail.split('/').filter(Boolean)) {
    current = resolve(current, part);
    try {
      if (lstatSync(current).isSymbolicLink())
        throw new Error(`路径含符号链接：${current}`);
    } catch (cause) {
      if (!absent(cause)) throw cause;
    }
  }
  return absolute;
}
function capture(path: string): Tree {
  const entries = new Map<string, Entry>();
  function walk(current: string, key: string) {
    let stat;
    try {
      stat = lstatSync(current);
    } catch (cause) {
      if (absent(cause)) return;
      throw cause;
    }
    if (stat.isDirectory()) {
      entries.set(key, { kind: 'directory', mode: stat.mode & 0o777 });
      for (const name of readdirSync(current).sort())
        walk(resolve(current, name), key ? `${key}/${name}` : name);
    } else if (stat.isFile()) {
      if (stat.nlink > 1) throw new Error(`保护路径不支持硬链接：${current}`);
      entries.set(key, {
        kind: 'file',
        mode: stat.mode & 0o777,
        content: readFileSync(current).toString('base64'),
      });
    } else throw new Error(`保护路径不支持链接或特殊文件：${current}`);
  }
  walk(path, '');
  return Object.fromEntries(entries);
}
export interface ProtectionReport {
  checked: boolean;
  violations: {
    path: string;
    changedPaths: string[];
    restored: boolean;
    error: string | null;
  }[];
}
export function protect(
  checkout: string,
  paths: string[],
  snapshotFile: string,
) {
  const roots = [...new Set(paths.map((path) => safePath(checkout, path)))]
    .sort((a, b) => a.length - b.length)
    .filter(
      (path, i, all) =>
        !all.slice(0, i).some((parent) => path.startsWith(`${parent}/`)),
    );
  if (roots.includes(checkout))
    throw new Error('保护清单请列出具体文件或子目录，不支持 checkout 根目录');
  const snapshots = roots.map((path) => ({ path, tree: capture(path) }));
  writeFileSync(snapshotFile, JSON.stringify(snapshots), {
    flag: 'wx',
    mode: 0o600,
  });
  return (): ProtectionReport => {
    const report: ProtectionReport = { checked: true, violations: [] };
    for (const { path, tree } of snapshots) {
      let changed: boolean;
      let changedPaths = [path];
      try {
        safePath(checkout, path);
        const after = capture(path);
        changedPaths = [
          ...new Set([...Object.keys(tree), ...Object.keys(after)]),
        ]
          .filter(
            (key) => JSON.stringify(tree[key]) !== JSON.stringify(after[key]),
          )
          .map((key) => resolve(path, key));
        changed = changedPaths.length > 0;
      } catch {
        changed = true;
      }
      if (!changed) continue;
      const violation: ProtectionReport['violations'][number] = {
        path,
        changedPaths,
        restored: false,
        error: null,
      };
      report.violations.push(violation);
      try {
        // 祖先变成链接时拒绝写入；根本身变成链接时 rm 只移除链接。
        safePath(checkout, dirname(path));
        if (path === checkout)
          throw new Error('checkout 根变化需人工恢复，快照已保留');
        rmSync(path, { recursive: true, force: true });
        for (const [key, entry] of Object.entries(tree)) {
          const target = resolve(path, key);
          if (entry.kind === 'directory')
            mkdirSync(target, { recursive: true });
          else {
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, Buffer.from(entry.content, 'base64'), {
              mode: entry.mode,
            });
          }
        }
        // 最后恢复目录权限，避免只读目录阻碍其子项恢复。
        for (const [key, entry] of Object.entries(tree).reverse())
          chmodSync(resolve(path, key), entry.mode);
        violation.restored =
          JSON.stringify(capture(path)) === JSON.stringify(tree);
        if (!violation.restored) violation.error = '恢复后状态与快照不一致';
      } catch (cause) {
        violation.error = String(cause);
      }
    }
    return report;
  };
}
