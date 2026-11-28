import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { z } from 'zod';

const packageJsonSchema = z.object({
  scripts: z.object({
    prepare: z.string().min(1),
  }),
});

interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface HookTestRepo {
  root: string;
  repo: string;
  bin: string;
  logFile: string;
  env: NodeJS.ProcessEnv;
  runGit(
    args: string[],
    extraEnv?: NodeJS.ProcessEnv,
    cwd?: string,
  ): CommandResult;
  readPnpmCalls(): string[];
}

function runCommand(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): CommandResult {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function createHookTestRepo(t: TestContext): HookTestRepo {
  const root = mkdtempSync(join(tmpdir(), 'sofa-githooks-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const repo = join(root, 'repo');
  const bin = join(root, 'bin');
  const logFile = join(root, 'pnpm-calls.log');
  mkdirSync(repo);
  mkdirSync(bin);

  cpSync(resolve('.githooks'), join(repo, '.githooks'), { recursive: true });
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({ name: 'sofa-hook-test', private: true }, null, 2),
  );
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(repo, 'README.md'), 'init\n');

  writeFileSync(
    join(bin, 'pnpm'),
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'if [[ -n "${FAKE_PNPM_LOG:-}" ]]; then',
      '  printf "%s\\n" "$*" >> "$FAKE_PNPM_LOG"',
      'fi',
      'if [[ -n "${FAKE_PNPM_FAIL_MATCH:-}" && "$*" == *"${FAKE_PNPM_FAIL_MATCH}"* ]]; then',
      '  echo "mock pnpm failed on: $*" >&2',
      '  exit 1',
      'fi',
      'exit "${FAKE_PNPM_EXIT:-0}"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );

  const basePath = process.env.PATH ?? '';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${basePath}`,
    FAKE_PNPM_LOG: logFile,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };

  function runGit(
    args: string[],
    extraEnv: NodeJS.ProcessEnv = {},
    cwd = repo,
  ): CommandResult {
    return runCommand('git', args, cwd, { ...env, ...extraEnv });
  }

  function mustGit(args: string[]): string {
    const res = runGit(args);
    assert.equal(res.status, 0, `git ${args.join(' ')} 失败: ${res.stderr}`);
    return res.stdout.trim();
  }

  mustGit(['init', '-q']);
  mustGit(['config', 'user.name', 'SOFA Test']);
  mustGit(['config', 'user.email', 'test@example.invalid']);
  mustGit(['config', 'core.hooksPath', '.githooks']);
  mustGit(['add', '.']);
  mustGit(['commit', '--no-verify', '-m', 'init']);

  return {
    root,
    repo,
    bin,
    logFile,
    env,
    runGit,
    readPnpmCalls() {
      if (!existsSync(logFile)) {
        return [];
      }
      return readFileSync(logFile, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    },
  };
}

await test('post-checkout 在 pnpm install --offline 失败时不阻断 git worktree add 并输出恢复指引', (t) => {
  const ctx = createHookTestRepo(t);
  const target = join(ctx.root, 'wt-degraded');

  const result = ctx.runGit(['worktree', 'add', '-b', 'feat-test', target], {
    FAKE_PNPM_EXIT: '1',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(target), true);
  assert.match(result.stderr, /pnpm install/);
  assert.deepEqual(ctx.readPnpmCalls(), ['install --offline']);

  const branchRes = ctx.runGit(['-C', target, 'branch', '--show-current']);
  assert.equal(branchRes.status, 0, branchRes.stderr);
  assert.equal(branchRes.stdout.trim(), 'feat-test');

  const statusRes = ctx.runGit(['-C', target, 'status', '--short']);
  assert.equal(statusRes.status, 0, statusRes.stderr);
});

await test('post-checkout 在显式开启 SOFA_POST_CHECKOUT_STRICT=1 且 pnpm 失败时阻断', (t) => {
  const ctx = createHookTestRepo(t);
  const target = join(ctx.root, 'wt-strict');

  const result = ctx.runGit(['worktree', 'add', '-b', 'feat-strict', target], {
    FAKE_PNPM_EXIT: '1',
    SOFA_POST_CHECKOUT_STRICT: '1',
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /pnpm install/);
  assert.deepEqual(ctx.readPnpmCalls(), ['install --offline']);
});

await test('post-checkout 在 pnpm 可用时向其传递 install --offline', (t) => {
  const ctx = createHookTestRepo(t);
  const target = join(ctx.root, 'wt-ok');

  const result = ctx.runGit(['worktree', 'add', '-b', 'feat-ok', target], {
    FAKE_PNPM_EXIT: '0',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(ctx.readPnpmCalls(), ['install --offline']);
});

await test('pre-commit 在缺少 node_modules 时阻断提交并提示运行 pnpm install', (t) => {
  const ctx = createHookTestRepo(t);
  writeFileSync(join(ctx.repo, 'README.md'), 'changed\n');
  const addRes = ctx.runGit(['add', 'README.md']);
  assert.equal(addRes.status, 0, addRes.stderr);

  const commitRes = ctx.runGit(['commit', '-m', 'missing node_modules']);
  assert.notEqual(commitRes.status, 0);
  assert.match(commitRes.stderr, /pnpm install/);
  assert.deepEqual(ctx.readPnpmCalls(), []);

  const countRes = ctx.runGit(['rev-list', '--count', 'HEAD']);
  assert.equal(countRes.stdout.trim(), '1');
});

await test('pre-commit 在静态检查失败时阻断提交并提示修复命令', (t) => {
  const ctx = createHookTestRepo(t);
  mkdirSync(join(ctx.repo, 'node_modules'));
  writeFileSync(join(ctx.repo, 'README.md'), 'changed\n');
  const addRes = ctx.runGit(['add', 'README.md']);
  assert.equal(addRes.status, 0, addRes.stderr);

  const commitRes = ctx.runGit(['commit', '-m', 'lint fails'], {
    FAKE_PNPM_EXIT: '0',
    FAKE_PNPM_FAIL_MATCH: 'run lint',
  });
  assert.notEqual(commitRes.status, 0);
  assert.match(commitRes.stderr, /pnpm run format && pnpm run lint:fix/);
  assert.deepEqual(ctx.readPnpmCalls(), ['run typecheck', 'run lint']);

  const countRes = ctx.runGit(['rev-list', '--count', 'HEAD']);
  assert.equal(countRes.stdout.trim(), '1');
});

await test('pre-commit 在静态检查全部通过时放行提交', (t) => {
  const ctx = createHookTestRepo(t);
  mkdirSync(join(ctx.repo, 'node_modules'));
  writeFileSync(join(ctx.repo, 'README.md'), 'changed\n');
  const addRes = ctx.runGit(['add', 'README.md']);
  assert.equal(addRes.status, 0, addRes.stderr);

  const commitRes = ctx.runGit(['commit', '-m', 'checks pass'], {
    FAKE_PNPM_EXIT: '0',
  });
  assert.equal(commitRes.status, 0, commitRes.stderr);
  assert.deepEqual(ctx.readPnpmCalls(), [
    'run typecheck',
    'run lint',
    'run format:check',
  ]);

  const countRes = ctx.runGit(['rev-list', '--count', 'HEAD']);
  assert.equal(countRes.stdout.trim(), '2');
});

await test('package.json prepare 脚本在 Git 仓库中设置 core.hooksPath 并在非 Git 目录静默跳过', (t) => {
  const raw: unknown = JSON.parse(
    readFileSync(resolve('package.json'), 'utf8'),
  );
  const pkg = packageJsonSchema.parse(raw);
  const prepareScript = pkg.scripts.prepare;

  const root = mkdtempSync(join(tmpdir(), 'sofa-prepare-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const gitRepo = join(root, 'git-repo');
  const nonGitDir = join(root, 'non-git');
  mkdirSync(gitRepo);
  mkdirSync(nonGitDir);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };

  const initRes = runCommand('git', ['init', '-q'], gitRepo, env);
  assert.equal(initRes.status, 0, initRes.stderr);

  const gitPrepareRes = runCommand('sh', ['-c', prepareScript], gitRepo, env);
  assert.equal(gitPrepareRes.status, 0, gitPrepareRes.stderr);

  const hooksPathRes = runCommand(
    'git',
    ['config', '--get', 'core.hooksPath'],
    gitRepo,
    env,
  );
  assert.equal(hooksPathRes.status, 0, hooksPathRes.stderr);
  assert.equal(hooksPathRes.stdout.trim(), '.githooks');

  const nonGitPrepareRes = runCommand(
    'sh',
    ['-c', prepareScript],
    nonGitDir,
    env,
  );
  assert.equal(nonGitPrepareRes.status, 0, nonGitPrepareRes.stderr);
});
