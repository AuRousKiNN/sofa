import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import {
  reportFileName,
  stateFileName,
} from '../../src/modules/history/artifacts.ts';

export const cli = resolve('dist/main.js');
export const fixture = resolve('scripts/fixtures/codex.ts');
export const backgroundControl = `--import=${resolve('scripts/fixtures/background-control.ts')}`;

export type TestContext = {
  after(fn: () => void | Promise<void>): void;
};

export interface SetupResult {
  root: string;
  checkout: string;
  home: string;
  scenario: string;
  trace: string;
  git(...args: string[]): string;
  base: string;
  run(...args: string[]): {
    code: number | null;
    stderr: string;
    raw: unknown;
    data: Record<string, unknown>;
  };
  env: NodeJS.ProcessEnv;
}

export function object(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return Object.fromEntries(Object.entries(value));
}

export function array(value: unknown): unknown[] {
  assert.ok(Array.isArray(value));
  return value;
}

export function setup(
  t: TestContext,
  steps: unknown[],
  maxRepairRounds = 2,
  autoRetro = false,
): SetupResult {
  const root = mkdtempSync(join(tmpdir(), 'sofa-issue-'));
  t.after(() => {
    if (existsSync(trace))
      for (const line of readFileSync(trace, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)) {
        const entry = object(JSON.parse(line) as unknown);
        if (
          entry.role === 'retro' &&
          entry.method === 'thread/start' &&
          entry.pid
        )
          stopExecutor(entry);
      }
    rmSync(root, { recursive: true, force: true });
  });
  const checkout = join(root, 'checkout'),
    home = join(root, 'home'),
    bin = join(root, 'bin');
  for (const path of [checkout, home, bin]) mkdirSync(path);
  const scenario = join(root, 'scenario.json'),
    trace = join(root, 'trace.jsonl');
  writeFileSync(scenario, JSON.stringify(steps));
  writeFileSync(trace, '');
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  writeFileSync(
    join(bin, 'codex'),
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture)} "$@"\n`,
    { mode: 0o755 },
  );
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    SOFA_FIXTURE: scenario,
    SOFA_TRACE: trace,
    NODE_OPTIONS: backgroundControl,
    SOFA_FIXTURE_AUTO_RETRO: autoRetro ? 'run' : 'skip',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
  function git(...args: string[]) {
    return execFileSync('git', args, {
      cwd: checkout,
      env,
      encoding: 'utf8',
    }).trim();
  }
  git('init', '-q');
  git('config', 'user.name', 'SOFA Test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(
    join(checkout, 'sofa.json'),
    JSON.stringify({
      version: 1,
      quality: [
        {
          name: '检查',
          command: process.execPath,
          args: ['-e', 'process.exit(0)'],
        },
      ],
      maxRepairRounds,
    }),
  );
  writeFileSync(join(checkout, 'README.md'), '初始文档\n');
  git('add', '.');
  git('commit', '-qm', '初始提交');
  const base = git('rev-parse', 'HEAD');
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: checkout,
      env,
      encoding: 'utf8',
      timeout: 20000,
    });
    assert.ifError(result.error);
    const raw: unknown = result.stdout.trim() ? JSON.parse(result.stdout) : {};
    return {
      code: result.status,
      stderr: result.stderr,
      raw,
      data: Array.isArray(raw) ? {} : object(raw),
    };
  }
  return { root, checkout, home, scenario, trace, git, base, run, env };
}

export const issue = {
  url: 'https://github.com/example/project/issues/1',
  title: '规格',
};

export const builder = (summary: string, commitMessage: string) => ({
  summary,
  commitMessage,
  scopeExtensions: [],
  remainingIssues: [],
});

export const review = (approved = true) => ({
  summary: '双维度审查',
  approved,
  standards: {
    report: '未发现明确规范违规。\n判断性气味：0。',
    summary: '规范符合',
    findings: [],
  },
  spec: {
    report: approved
      ? '未发现规格偏差。'
      : '**[P1] 尚缺验收行为。**\nissue #1 要求保留草稿；feature.txt:12 尚未实现。建议补齐行为及回归。',
    summary: '需求符合',
    findings: approved
      ? []
      : [
          {
            finding: '尚缺验收行为',
            evidence: ['issue #1 验收条件'],
            blocking: true,
          },
        ],
  },
});

export function buildSteps(count = 1) {
  return Array.from({ length: count }, () => [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
  ]).flat();
}

export function config(f: SetupResult, values: Record<string, unknown>) {
  const path = join(f.checkout, 'sofa.json');
  writeFileSync(
    path,
    JSON.stringify({
      ...object(JSON.parse(readFileSync(path, 'utf8')) as unknown),
      ...values,
    }),
  );
  // 首次运行前的配置属于干净基线；恢复期间的配置改动保留在现场。
  if (!existsSync(join(f.home, '.sofa', 'sofa.db'))) {
    f.git('add', 'sofa.json');
    f.git('commit', '--amend', '--no-edit', '-q');
    f.base = f.git('rev-parse', 'HEAD');
  }
}

export function stages(detail: Record<string, unknown>, key: string) {
  return array(detail.stages)
    .map(object)
    .filter((stage) => stage.key === key);
}

export async function startWeb(t: TestContext, f: SetupResult, port = '0') {
  const child = spawn(process.execPath, [cli, 'web', '--port', port], {
    cwd: f.checkout,
    env: f.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ended = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGTERM');
    await ended;
  });
  const url = await new Promise<string>((resolve, reject) => {
    let output = '',
      errors = '';
    child.once('error', reject);
    child.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString();
    });
    child.once('exit', () => reject(new Error(`Web 提前结束：${errors}`)));
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes('\n')) {
        try {
          assert.match(
            output,
            /^SOFA Web runs on: http:\/\/127\.0\.0\.1:\d+\n$/,
          );
          resolve(output.trim().slice('SOFA Web runs on: '.length));
        } catch (cause) {
          reject(cause instanceof Error ? cause : new Error(String(cause)));
        }
      }
    });
  });
  async function get(path: string) {
    const response = await fetch(url + path, {
      signal: AbortSignal.timeout(3000),
    });
    const body: unknown = await response.json();
    return { status: response.status, data: object(body) };
  }
  return { child, ended, url, get };
}

const retroArtifactTimeout = 15000;
function readRetroArtifact(path: string) {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? Object.fromEntries(Object.entries(raw))
      : null;
  } catch {
    return null;
  }
}
function describeRetroArtifact(directory: string, name: string) {
  try {
    return readFileSync(join(directory, name), 'utf8');
  } catch {
    return '（不存在）';
  }
}
export async function waitForRetroArtifact(
  f: SetupResult,
  runId: string,
  expected: 'reported' | 'failed',
) {
  const directory = join(f.home, '.sofa', 'runs', runId, 'retro');
  const reportPath = join(directory, reportFileName);
  const statePath = join(directory, stateFileName);
  const deadline = Date.now() + retroArtifactTimeout;
  while (Date.now() < deadline) {
    const report = readRetroArtifact(reportPath);
    if (report?.runId === runId && report.role === 'retro') {
      if (expected === 'reported') return report;
      throw new Error(
        `期望后台复盘失败，但已发布正式报告：${reportPath}\n${JSON.stringify(report)}`,
      );
    }
    const state = readRetroArtifact(statePath);
    if (
      state?.runId === runId &&
      state.role === 'retro' &&
      state.status === 'failed'
    ) {
      if (expected === 'failed') return state;
      throw new Error(
        `等待后台复盘报告时发现失败状态：${statePath}\n${JSON.stringify(state)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  let entries: string;
  try {
    entries = readdirSync(directory).join(', ') || '（空）';
  } catch {
    entries = '（目录不存在或不可读）';
  }
  throw new Error(
    [
      `等待后台复盘${expected === 'reported' ? '报告' : '失败状态'}超时（${retroArtifactTimeout}ms）：${directory}`,
      `目录内容：${entries}`,
      `${stateFileName}：${describeRetroArtifact(directory, stateFileName)}`,
      `${reportFileName}：${describeRetroArtifact(directory, reportFileName)}`,
    ].join('\n'),
  );
}

export async function retroReport(f: SetupResult, runId: string) {
  const requested = f.run('retro', runId);
  assert.equal(requested.code, 0, requested.stderr);
  await waitForRetroArtifact(f, runId, 'reported');
  const shown = f.run('show', runId, '--retro', '--json');
  assert.equal(shown.code, 0, shown.stderr);
  assert.equal(shown.data.status, 'reported', JSON.stringify(shown.data));
  assert.deepEqual(f.run('show', runId, '--retro').data, shown.data);
  assert.deepEqual(f.run('show', runId, '--json').data.retro, shown.data);
  return object(shown.data.report);
}

export async function backgroundReady(
  predicate: () => boolean,
  timeoutMs = 5000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(predicate(), '等待后台状态超时');
}

export function backgroundCli(
  f: SetupResult,
  t: TestContext,
  args: string[],
  extra: Record<string, string> = {},
) {
  const child = spawn(process.execPath, [cli, ...args], {
    cwd: f.checkout,
    env: {
      ...f.env,
      NODE_OPTIONS: backgroundControl,
      ...extra,
    },
  });
  let stdout = '',
    stderr = '';
  child.stdout.on('data', (data: Buffer) => {
    stdout += data.toString();
  });
  child.stderr.on('data', (data: Buffer) => {
    stderr += data.toString();
  });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    await closed;
  });
  return {
    async result() {
      const result: unknown[] = await closed;
      assert.equal(result[0], 0, stderr);
      return object(JSON.parse(stdout) as unknown);
    },
  };
}

export function retroExecutors(f: SetupResult) {
  return readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => object(JSON.parse(line) as unknown))
    .filter(
      (entry) => entry.role === 'retro' && entry.method === 'thread/start',
    );
}

export function stopExecutor(entry: Record<string, unknown>) {
  for (const pid of [entry.parentPid, entry.pid]) {
    try {
      process.kill(Number(pid), 'SIGKILL');
    } catch (cause) {
      if (!(
        cause instanceof Error &&
        'code' in cause &&
        cause.code === 'ESRCH'
      ))
        throw cause;
    }
  }
}

export function assertRetroViews(
  f: SetupResult,
  runId: string,
  status: string,
) {
  const shown = f.run('show', runId, '--retro', '--json');
  assert.equal(shown.code, 0, shown.stderr);
  assert.equal(shown.data.status, status, JSON.stringify(shown.data));
  assert.deepEqual(f.run('show', runId, '--retro').data, shown.data);
  assert.deepEqual(f.run('show', runId, '--json').data.retro, shown.data);
  return shown.data;
}
