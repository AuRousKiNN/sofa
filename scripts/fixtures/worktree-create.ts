import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [branch, path, mode = 'normal'] = process.argv.slice(2);
if (!branch || !path) throw new Error('需要分支和目标路径');
if (process.env.SOFA_SOURCE_CHECKOUT || process.env.SOFA_NEW_WORKTREE)
  throw new Error('项目命令不依赖 SOFA 专用环境变量');
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: process.cwd(), encoding: 'utf8' }).trim();
if (mode === 'unregistered') mkdirSync(path, { recursive: true });
else if (mode === 'other-repo') {
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', path]);
} else {
  const actualBranch = mode === 'wrong-branch' ? 'unexpected-branch' : branch;
  const exists = (() => {
    try {
      git('show-ref', '--verify', '--quiet', `refs/heads/${actualBranch}`);
      return true;
    } catch {
      return false;
    }
  })();
  if (exists) git('worktree', 'add', '--', path, actualBranch);
  else git('worktree', 'add', '-b', actualBranch, '--', path, 'HEAD');
  writeFileSync(
    join(path, 'create-report.json'),
    JSON.stringify({
      cwd: process.cwd(),
      branch,
      path,
      mode,
      marker: readFileSync('README.md', 'utf8'),
    }),
  );
  if (mode === 'fail') {
    writeFileSync(join(path, 'partial.txt'), '保留');
    console.error('项目准备失败');
    process.exit(23);
  }
  if (mode === 'wait') {
    const child = spawn(
      process.execPath,
      [
        '-e',
        'setTimeout(() => require("node:fs").writeFileSync(process.argv[1], "迟到写入"), 500)',
        join(path, 'late.txt'),
      ],
      { stdio: 'inherit' },
    );
    writeFileSync(join(path, 'waiting.txt'), '等待取消');
    await new Promise<void>((resolve) => child.once('exit', () => resolve()));
  }
  if (mode === 'missing-config')
    rmSync(join(path, 'sofa.json'), { force: true });
  if (mode === 'copy-fail') rmSync('sofa.json');
  if (mode === 'wrong-project') {
    const file = join(path, 'sofa.json');
    const parsedConfig: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (
      typeof parsedConfig !== 'object' ||
      parsedConfig === null ||
      Array.isArray(parsedConfig)
    ) {
      throw new Error('sofa.json 必须为 JSON 对象');
    }
    const config: Record<string, unknown> = Object.fromEntries(
      Object.entries(parsedConfig),
    );
    config.project = '另一个项目';
    writeFileSync(file, JSON.stringify(config));
  }
}
