import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';

const cli = resolve('dist/main.js');
const fixture = resolve('scripts/fixtures/codex.ts');
function object(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return Object.fromEntries(Object.entries(value));
}
function array(value: unknown): unknown[] {
  assert.ok(Array.isArray(value));
  return value;
}
function setup(
  t: { after(fn: () => void): void },
  steps: unknown[],
  maxRepairRounds = 2,
) {
  const root = mkdtempSync(join(tmpdir(), 'sofa-issue-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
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
const issue = {
  url: 'https://github.com/example/project/issues/1',
  title: '规格',
};
await test('plan 从指令发布规格并通过 show 保留 issue 引用', (t) => {
  const f = setup(t, [
    { role: 'planner', output: { summary: '已发布', issue } },
  ]);
  const result = f.run('plan', '为 example/project 规划新功能');
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(object(object(result.data.result).agent).result, {
    role: 'planner',
    summary: '已发布',
    issue,
  });
  const detail = f.run('show', String(result.data.runId));
  assert.equal(array(detail.data.stages).length, 1);
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
  const trace = readFileSync(f.trace, 'utf8');
  assert.match(trace, /Problem Statement/);
  assert.match(trace, /ready-for-agent/);
  assert.doesNotMatch(trace, /Check with the user that these seams/);
});
await test('decompose 返回任务、父 issue 与原生阻塞关系，使用角色配置', (t) => {
  const tasks = [
    {
      issue: { ...issue, url: 'https://github.com/example/project/issues/2' },
      parent: issue.url,
      blockedBy: [],
    },
    {
      issue: { ...issue, url: 'https://github.com/example/project/issues/3' },
      parent: issue.url,
      blockedBy: ['https://github.com/example/project/issues/2'],
    },
  ];
  const f = setup(t, [
    { role: 'decomposer', output: { summary: '已拆分', tasks } },
  ]);
  const path = join(f.checkout, 'sofa.json');
  writeFileSync(
    path,
    JSON.stringify({
      ...object(JSON.parse(readFileSync(path, 'utf8')) as unknown),
      roles: { decomposer: { reasoningEffort: 'high' } },
    }),
  );
  const result = f.run('decompose', `拆分 ${issue.url}`);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    object(object(object(result.data.result).agent).result).tasks,
    tasks,
  );
  const trace = readFileSync(f.trace, 'utf8');
  assert.match(trace, /expand–contract/);
  assert.match(trace, /native blocking/);
  assert.doesNotMatch(trace, /Iterate until the user approves/);
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
});
const builder = (summary: string, files: string[], commitMessage: string) => ({
  summary,
  files,
  commitMessage,
  scopeExtensions: [],
  remainingIssues: [],
});
const review = (approved = true) => ({
  summary: '双维度审查',
  approved,
  standards: { summary: '规范符合', findings: [] },
  spec: {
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
await test('build 使用 builder 消息提交后再审查固定基准，并独立提交文档', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现\n' },
      output: builder('实现功能', ['feature.txt'], '实现：新增功能'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '实现：新增功能',
      output: review(),
    },
    {
      role: 'documenter',
      writes: { 'README.md': '使用新功能\n' },
      output: { summary: '使用说明', files: ['README.md'] },
    },
  ]);
  const result = f.run('build', `实施 ${issue.url}`);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.data.acceptance, 'passed');
  assert.equal(object(result.data.result).reviewBase, f.base);
  assert.equal(
    f.git('log', '-2', '--format=%s'),
    '文档：使用说明\n实现：新增功能',
  );
  const trace = readFileSync(f.trace, 'utf8');
  assert.match(trace, new RegExp(`git diff ${f.base}\\.\\.\\.HEAD`));
  assert.match(trace, /Implement the work described/);
  assert.match(trace, /smell baseline/);
  assert.match(trace, /Standards/);
  assert.match(trace, /Spec/);
  const detail = f.run('show', String(result.data.runId));
  assert.deepEqual(
    array(detail.data.stages)
      .map((v) => object(v).key)
      .sort(),
    [
      'review-base',
      'builder',
      'quality',
      'implementation-commit',
      'reviewer',
      'acceptance',
      'documenter',
      'document-commit',
    ].sort(),
  );
});
function config(f: ReturnType<typeof setup>, values: Record<string, unknown>) {
  const path = join(f.checkout, 'sofa.json');
  writeFileSync(
    path,
    JSON.stringify({
      ...object(JSON.parse(readFileSync(path, 'utf8')) as unknown),
      ...values,
    }),
  );
}
function stages(detail: Record<string, unknown>, key: string) {
  return array(detail.stages)
    .map(object)
    .filter((stage) => stage.key === key);
}
await test('检查失败不提交或审查；下一轮提交包括失败轮次遗留文件，审查拒绝共享额度', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'first.txt': '保留' },
      output: builder('第一轮', ['first.txt'], '不应提交'),
    },
    {
      role: 'builder',
      writes: { 'second.txt': '修复' },
      output: builder('修复检查', ['second.txt'], '检查修复提交'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '检查修复提交',
      output: review(false),
    },
    {
      role: 'builder',
      writes: { 'second.txt': '再次修复' },
      output: builder('修复审查', ['second.txt'], '审查修复提交'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '审查修复提交',
      output: review(false),
    },
  ]);
  config(f, {
    quality: [
      {
        name: '首轮失败',
        command: process.execPath,
        args: [
          '-e',
          "process.exit(require('node:fs').existsSync('second.txt') ? 0 : 1)",
        ],
      },
      {
        name: '后续检查仍执行',
        command: process.execPath,
        args: ['-e', "require('node:fs').appendFileSync('check-count', 'x')"],
      },
    ],
  });
  const result = f.run('build', `实施 ${issue.url}`);
  assert.equal(result.code, 1, result.stderr);
  assert.equal(result.data.status, 'completed');
  assert.equal(result.data.acceptance, 'failed');
  assert.equal(readFileSync(join(f.checkout, 'check-count'), 'utf8'), 'xxx');
  assert.equal(f.git('show', 'HEAD~1:first.txt'), '保留');
  const detail = f.run('show', String(result.data.runId)).data;
  assert.deepEqual(
    stages(detail, 'implementation-commit').map((v) => v.round),
    [1, 2],
  );
  assert.deepEqual(
    stages(detail, 'reviewer').map((v) => v.round),
    [1, 2],
  );
  assert.equal(stages(detail, 'quality').length, 3);
  for (const stage of stages(detail, 'reviewer'))
    assert.match(String(object(stage.result).input), new RegExp(f.base));
  config(f, { maxRepairRounds: 9 });
  assert.equal(f.run('resume', String(result.data.runId)).code, 2);
});
await test('提交失败恢复复用 builder 消息和检查，通过后才调用 reviewer', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现' },
      output: builder('实现', ['feature.txt'], '保存的提交消息'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '保存的提交消息',
      output: review(),
    },
    { role: 'documenter', output: { summary: '文档无需变化', files: [] } },
  ]);
  const hook = join(f.checkout, '.git/hooks/pre-commit');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const first = f.run('build', `实施 ${issue.url}`);
  assert.equal(first.data.status, 'interrupted');
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
  rmSync(hook);
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  const detail = f.run('show', String(first.data.runId)).data;
  assert.equal(array(stages(detail, 'builder')[0]?.attempts).length, 1);
  assert.equal(array(stages(detail, 'quality')[0]?.attempts).length, 1);
  assert.equal(
    array(stages(detail, 'implementation-commit')[0]?.attempts).length,
    2,
  );
  assert.equal(object(resumed.data.result).reviewBase, f.base);
});
await test('实现提交后 reviewer 中断，恢复保留最初基准并使用当前角色配置', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现' },
      output: builder('实现', ['feature.txt'], '实现提交'),
    },
    { role: 'reviewer', fail: true },
    { role: 'reviewer', expectedHeadMessage: '实现提交', output: review() },
    { role: 'documenter', output: { summary: '无文档变动', files: [] } },
  ]);
  const first = f.run('build', `实施 ${issue.url}`);
  assert.equal(first.data.status, 'interrupted');
  const head = f.git('rev-parse', 'HEAD');
  assert.notEqual(head, f.base);
  writeFileSync(join(f.checkout, 'review-prompt.md'), '本次恢复的新提示词');
  config(f, { roles: { reviewer: { promptFile: 'review-prompt.md' } } });
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(object(resumed.data.result).reviewBase, f.base);
  assert.equal(f.git('rev-parse', 'HEAD'), head);
  const detail = f.run('show', String(first.data.runId)).data;
  const stage = stages(detail, 'reviewer')[0];
  assert.equal(array(stage?.attempts).length, 2);
  assert.match(
    String(object(stage?.result).instructions),
    /本次恢复的新提示词/,
  );
  assert.equal(
    array(stages(detail, 'implementation-commit')[0]?.attempts).length,
    1,
  );
});
await test('文档角色与提交分别中断后，恢复保持 passed 验收且不重做实现', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现' },
      output: builder('实现', ['feature.txt'], '实现提交'),
    },
    { role: 'reviewer', output: review() },
    { role: 'documenter', fail: true },
    {
      role: 'documenter',
      writes: { 'README.md': '文档更新' },
      output: { summary: '更新文档', files: ['README.md'] },
    },
  ]);
  const first = f.run('build', `实施 ${issue.url}`);
  assert.equal(first.data.acceptance, 'passed');
  assert.equal(first.data.status, 'interrupted');
  const hook = join(f.checkout, '.git/hooks/pre-commit');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const second = f.run('resume', String(first.data.runId));
  assert.equal(second.data.acceptance, 'passed');
  assert.equal(second.data.status, 'interrupted');
  rmSync(hook);
  const third = f.run('resume', String(first.data.runId));
  assert.equal(third.code, 0, third.stderr);
  const detail = f.run('show', String(first.data.runId)).data;
  assert.equal(array(stages(detail, 'documenter')[0]?.attempts).length, 2);
  assert.equal(array(stages(detail, 'document-commit')[0]?.attempts).length, 2);
  assert.equal(array(stages(detail, 'reviewer')[0]?.attempts).length, 1);
});
await test('builder 缺少提交消息及 reviewer 阻塞却批准时在同会话纠正', (t) => {
  const invalidReview = review(false);
  invalidReview.approved = true;
  const suggestion = review();
  suggestion.spec.findings = [
    { finding: '建议改善命名', evidence: ['feature.txt'], blocking: false },
  ];
  const f = setup(t, [
    {
      role: 'builder',
      replies: [
        {
          summary: '缺消息',
          files: [],
          scopeExtensions: [],
          remainingIssues: [],
        },
        builder('完整结果', [], '无需变动'),
      ],
    },
    { role: 'reviewer', replies: [invalidReview, suggestion] },
    { role: 'documenter', output: { summary: '无需变动', files: [] } },
  ]);
  const result = f.run('build', `实施 ${issue.url}`);
  assert.equal(result.code, 0, result.stderr);
  const detail = f.run('show', String(result.data.runId)).data;
  for (const name of ['builder', 'reviewer']) {
    const record = object(stages(detail, name)[0]?.result);
    assert.equal(array(record.turns).length, 2);
    assert.equal(record.threadId, 'thread');
  }
});
await test('发布得到 issue 后保护核查失败，保留结果并恢复已有用户内容', (t) => {
  const f = setup(t, [
    {
      role: 'planner',
      replies: [
        { summary: '发布部分完成', issue },
        { summary: '发布部分完成', issue },
      ],
      writes: { 'protected.txt': '违规修改' },
    },
  ]);
  writeFileSync(join(f.checkout, 'protected.txt'), '已有用户内容');
  config(f, { protectedPaths: ['protected.txt'] });
  const result = f.run('plan', '为 example/project 规划');
  assert.equal(result.data.status, 'interrupted');
  assert.equal(
    readFileSync(join(f.checkout, 'protected.txt'), 'utf8'),
    '已有用户内容',
  );
  const detail = f.run('show', String(result.data.runId)).data;
  const record = object(stages(detail, 'planner')[0]?.result);
  assert.deepEqual(object(record.result).issue, issue);
  assert.match(String(record.error), /保护/);
  assert.ok(array(f.run('logs', String(result.data.runId)).raw).length);
});
await test('scout、quality 与 document 独立入口仍可执行及查询', (t) => {
  const f = setup(t, [
    {
      role: 'scout',
      output: {
        summary: '调查',
        findings: [{ finding: '已存在功能', evidence: ['README.md'] }],
      },
    },
    {
      role: 'documenter',
      writes: { 'README.md': '独立更新' },
      output: { summary: '独立更新', files: ['README.md'] },
    },
  ]);
  const scout = f.run('scout', '调查当前实现');
  assert.equal(scout.code, 0, scout.stderr);
  const quality = f.run('quality');
  assert.equal(quality.code, 0, quality.stderr);
  assert.equal(quality.data.acceptance, 'unknown');
  const doc = f.run('document', '更新说明', '--target', 'README.md');
  assert.equal(doc.code, 0, doc.stderr);
  assert.equal(f.git('log', '-1', '--format=%s'), '文档：独立更新');
});
await test('进入修复轮次后中断，降低上限仍完成该轮且沿用审查基准', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('初次实现', [], '初次提交') },
    { role: 'reviewer', output: review(false) },
    { role: 'builder', fail: true },
    { role: 'builder', output: builder('完成已进入的修复', [], '修复提交') },
    { role: 'reviewer', output: review() },
    { role: 'documenter', output: { summary: '文档无需变动', files: [] } },
  ]);
  const first = f.run('build', `实施 ${issue.url}`);
  assert.equal(first.data.status, 'interrupted');
  config(f, { maxRepairRounds: 0 });
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(object(resumed.data.result).reviewBase, f.base);
  const detail = f.run('show', String(first.data.runId)).data;
  assert.deepEqual(
    stages(detail, 'builder').map((v) => v.round),
    [0, 1],
  );
  assert.equal(array(stages(detail, 'builder')[1]?.attempts).length, 2);
});
await test('发布阶段的协议失败保留可取得的 issue 原始输出及错误', (t) => {
  const f = setup(t, [
    {
      role: 'planner',
      failAfterReply: true,
      output: { summary: '已发布但后续操作失败', issue },
    },
  ]);
  const result = f.run('plan', '为 example/project 规划');
  assert.equal(result.data.status, 'interrupted');
  assert.match(String(result.data.error), /turn 未完成/);
  const logs = array(f.run('logs', String(result.data.runId)).raw).map(object);
  assert.ok(
    logs.some((log) =>
      readFileSync(String(log.stdout), 'utf8').includes(issue.url),
    ),
  );
});
await test(
  '同 checkout 互斥且 SIGTERM 取消释放锁，原 run 可以恢复',
  { timeout: 15000 },
  async (t) => {
    const f = setup(t, []);
    config(f, {
      quality: [
        {
          name: '长检查',
          command: process.execPath,
          args: ['-e', 'setInterval(() => {}, 1000)'],
        },
      ],
    });
    const child = spawn(process.execPath, [cli, 'quality'], {
      cwd: f.checkout,
      env: f.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const ended = once(child, 'exit');
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        await ended;
      }
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    await new Promise<void>((resolve, reject) => {
      let progress = '';
      child.once('error', reject);
      child.stderr.on('data', (chunk: Buffer) => {
        progress += chunk.toString();
        if (progress.includes('检查 长检查')) resolve();
      });
    });
    const competing = f.run('quality');
    assert.equal(competing.code, 1);
    assert.match(competing.stderr, /checkout 正被使用/);
    child.kill('SIGTERM');
    await ended;
    assert.equal(child.exitCode, 143);
    const first = object(JSON.parse(output) as unknown);
    config(f, {
      quality: [
        {
          name: '恢复检查',
          command: process.execPath,
          args: ['-e', 'process.exit(0)'],
        },
      ],
    });
    const resumed = f.run('resume', String(first.runId));
    assert.equal(resumed.code, 0, resumed.stderr);
  },
);
