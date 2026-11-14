import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { executeWorkflow } from '../dist/index.js';
import {
  array,
  builder,
  buildSteps,
  config,
  issue,
  object,
  review,
  setup,
  stages,
  startWeb,
} from './fixtures/harness.ts';

await test('交付工作流在建库前拒绝暂存、未暂存、删除及未跟踪改动', (t) => {
  for (const dirty of ['modified', 'staged', 'deleted', 'untracked']) {
    const f = setup(t, []);
    if (dirty === 'deleted') rmSync(join(f.checkout, 'README.md'));
    else if (dirty === 'untracked')
      writeFileSync(join(f.checkout, '未跟踪文件.txt'), '待处理');
    else writeFileSync(join(f.checkout, 'README.md'), '已有修改');
    if (dirty === 'staged') f.git('add', 'README.md');
    const status = f.git('status', '--porcelain');
    const result = f.run('build', '实施任务');
    assert.equal(result.code, 2, `build/${dirty}: ${result.stderr}`);
    assert.match(result.stderr, /工作区不不干净/);
    assert.equal(existsSync(join(f.home, '.sofa', 'sofa.db')), false);
    assert.equal(existsSync(join(f.home, '.sofa', 'runs')), false);
    assert.equal(readFileSync(f.trace, 'utf8'), '');
    assert.equal(f.git('status', '--porcelain'), status);
    assert.equal(f.git('rev-parse', 'HEAD'), f.base);
  }
});
await test('已有数据库时脏工作区不新增运行记录，全部变化提交仍遵守保护清单', (t) => {
  const f = setup(t, [{ role: 'builder', output: builder('实现', '实现') }]);
  config(f, {
    protectedPaths: ['protected.txt'],
    quality: [
      {
        name: '修改保护文件',
        command: process.execPath,
        args: [
          '-e',
          "require('node:fs').writeFileSync('protected.txt', '变化')",
        ],
      },
    ],
  });
  // 从仓库子目录执行，Git 根目录路径仍须映射到当前 checkout 的保护清单。
  const nested = join(f.checkout, '子 目录');
  mkdirSync(nested);
  writeFileSync(
    join(nested, 'sofa.json'),
    readFileSync(join(f.checkout, 'sofa.json')),
  );
  writeFileSync(join(nested, 'protected.txt'), '原始内容');
  f.git('add', '.');
  f.git('commit', '-qm', '准备子目录工作区');
  const run = f.run('build', '实施任务', '--cwd', nested);
  assert.equal(run.data.status, 'interrupted');
  assert.match(String(run.data.error), /提交路径无效或受保护：protected.txt/);
  assert.equal(f.git('diff', '--cached', '--name-only'), '');
  const before = f.run('runs').raw;
  const rejected = f.run('build', '再次实施', '--cwd', nested);
  assert.equal(rejected.code, 2, rejected.stderr);
  assert.match(rejected.stderr, /工作区不不干净/);
  assert.deepEqual(f.run('runs').raw, before);
});
await test('提交通过 Git 发现全部增删改名及检查产物，保留特殊文件名和提交消息', (t) => {
  const message = '实现功能及文档调整\n\n包含检查生成的产物';
  const renamed = '新 文档\n说明.md';
  const generated = '-生成 文件.txt';
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现' },
      output: builder('实现', message),
    },
    { role: 'reviewer', output: review() },
  ]);
  writeFileSync(join(f.checkout, '旧文件.txt'), '删除');
  f.git('add', '旧文件.txt');
  f.git('commit', '-qm', '准备删除场景');
  config(f, {
    quality: [
      {
        name: '生成产物并调整文档',
        command: process.execPath,
        args: [
          '-e',
          `const fs = require('node:fs'); fs.renameSync('README.md', ${JSON.stringify(renamed)}); fs.rmSync('旧文件.txt'); fs.writeFileSync(${JSON.stringify(generated)}, '产物');`,
        ],
      },
    ],
  });
  const result = f.run('build', '实施功能');
  assert.equal(result.code, 0, result.stderr);
  assert.equal(f.git('status', '--porcelain'), '');
  assert.equal(f.git('log', '-1', '--format=%B'), message);
  assert.equal(f.git('show', `HEAD:${renamed}`), '初始文档');
  assert.equal(f.git('show', `HEAD:${generated}`), '产物');
  assert.equal(f.git('ls-files', 'README.md', '旧文件.txt'), '');
  const commit = object(
    object(array(object(result.data.result).commits)[0]).result,
  );
  assert.deepEqual(
    array(commit.files).sort(),
    ['README.md', 'feature.txt', '旧文件.txt', renamed, generated].sort(),
  );
});
await test('build 使用 builder 消息提交实现与相关文档，固定基准审查通过即完成', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现\n', 'README.md': '使用新功能\n' },
      output: builder('实现功能', '实现：新增功能'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '实现：新增功能',
      output: review(),
    },
  ]);
  const result = f.run('build', `实施 ${issue.url}`);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.data.acceptance, 'passed');
  assert.equal(object(result.data.result).reviewBase, f.base);
  assert.equal(result.data.status, 'completed');
  assert.equal(f.git('log', '-1', '--format=%s'), '实现：新增功能');
  assert.equal(f.git('show', 'HEAD:README.md'), '使用新功能');
  assert.equal(f.git('status', '--porcelain'), '');
  const trace = readFileSync(f.trace, 'utf8');
  const head = f.git('rev-parse', 'HEAD');
  assert.ok(trace.includes(`git diff ${f.base}...${head}`));
  assert.ok(trace.includes(`git show --format= --name-status ${head}`));
  assert.match(trace, /Implement the work described/);
  assert.match(trace, /同时更新相关项目文档/);
  assert.ok(trace.includes('~/.sofa/guides/tdd.md'));
  assert.ok(trace.includes('~/.sofa/guides/tests.md'));
  assert.ok(trace.includes('~/.sofa/guides/mocking.md'));
  assert.ok(trace.includes('~/.sofa/guides/codebase-design.md'));
  assert.ok(
    trace.includes('Bundled smell baseline: ~/.sofa/guides/smell-baseline.md'),
  );
  const guides = join(f.home, '.sofa', 'guides');
  for (const name of [
    'tdd.md',
    'tests.md',
    'mocking.md',
    'codebase-design.md',
    'DEEPENING.md',
    'DESIGN-IT-TWICE.md',
    'smell-baseline.md',
    'LICENSE',
  ]) {
    assert.deepEqual(
      readFileSync(join(guides, name)),
      readFileSync(
        new URL(`../dist/modules/agents/guides/${name}`, import.meta.url),
      ),
    );
  }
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
    ].sort(),
  );
});
await test('build 从显式提交审查启动前已有的提交和每轮新改动', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('实现', '实现提交') },
    { role: 'reviewer', output: review(false) },
    {
      role: 'builder',
      writes: { 'feature.txt': '修复' },
      output: builder('回修', '回修提交'),
    },
    { role: 'reviewer', output: review() },
  ]);
  writeFileSync(join(f.checkout, 'existing.txt'), '启动前已有改动');
  f.git('add', 'existing.txt');
  f.git('commit', '-qm', '已有提交');
  const initialHead = f.git('rev-parse', 'HEAD');

  const result = f.run(
    'build',
    '实施任务',
    '--review-base',
    f.base.slice(0, 12),
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(object(result.data.result).reviewBase, f.base);
  const trace = readFileSync(f.trace, 'utf8');
  const finalHead = f.git('rev-parse', 'HEAD');
  assert.ok(trace.includes(`git diff ${f.base}...${initialHead}`));
  assert.ok(trace.includes(`git diff ${f.base}...${finalHead}`));
  assert.equal(
    f.git('diff', '--name-only', `${f.base}...${finalHead}`),
    'existing.txt\nfeature.txt',
  );
});
await test('build 在创建运行前拒绝无效的审查基准', (t) => {
  const f = setup(t, []);
  const branch = f.git('branch', '--show-current');
  f.git('switch', '-qc', 'other');
  f.git('commit', '--allow-empty', '-qm', '其他分支的提交');
  const other = f.git('rev-parse', 'HEAD');
  f.git('switch', '-q', branch);
  f.git('tag', 'deadbeef', f.base);
  const blob = f.git('rev-parse', 'HEAD:README.md');

  // 先在内存找同一四位前缀的两个 blob，只将这两个对象写入仓库。
  const objectFormat = f.git('rev-parse', '--show-object-format');
  const prefixes = new Map<string, string>();
  const candidate = join(f.root, 'blob');
  let ambiguous = '';
  for (let index = 0; !ambiguous; index++) {
    const content = String(index);
    const prefix = createHash(objectFormat)
      .update(`blob ${content.length}\0${content}`)
      .digest('hex')
      .slice(0, 4);
    const previous = prefixes.get(prefix);
    if (previous === undefined) prefixes.set(prefix, content);
    else {
      for (const value of [previous, content]) {
        writeFileSync(candidate, value);
        assert.ok(f.git('hash-object', '-w', candidate).startsWith(prefix));
      }
      ambiguous = prefix;
    }
  }

  for (const [value, reason] of [
    ['other', /需要完整提交 SHA/],
    ['deadbeef', /找不到该 SHA/],
    ['0'.repeat(40), /找不到该 SHA/],
    [ambiguous, /短 SHA 有歧义/],
    [blob, /不是提交/],
    [other, /必须是启动 HEAD 的祖先/],
  ] as const) {
    const rejected = f.run('build', '实施任务', '--review-base', value);
    assert.equal(rejected.code, 2, rejected.stderr);
    assert.match(rejected.stderr, reason);
    assert.equal(existsSync(join(f.home, '.sofa', 'sofa.db')), false);
    assert.equal(readFileSync(f.trace, 'utf8'), '');
  }

  const unsupported = f.run('plan', '规划任务', '--review-base', f.base);
  assert.equal(unsupported.code, 2, unsupported.stderr);
  assert.match(unsupported.stderr, /unknown option '--review-base'/);
});

await test('审查基准阶段中断后，build 恢复仍使用启动时的 SHA', async (t) => {
  for (const explicit of [false, true]) {
    await t.test(explicit ? '显式提交' : '默认 HEAD', async (t) => {
      const f = setup(t, buildSteps());
      f.git('commit', '--allow-empty', '-qm', '启动前提交');
      const expected = explicit ? f.base : f.git('rev-parse', 'HEAD');
      const controller = new AbortController();
      const started = await executeWorkflow({
        directory: f.checkout,
        dataRoot: join(f.home, '.sofa'),
        workflow: 'build',
        request: '实施任务',
        ...(explicit ? { reviewBase: expected } : {}),
        signal: controller.signal,
        progress(message) {
          if (message.startsWith('阶段 review-base')) controller.abort();
        },
      });

      assert.equal(started.status, 'interrupted');
      const detail = f.run('show', started.runId);
      assert.equal(
        stages(detail.data, 'review-base')[0]?.status,
        'interrupted',
      );
      assert.equal(readFileSync(f.trace, 'utf8'), '');
      f.git('commit', '--allow-empty', '-qm', '中断后提交');
      const resumed = f.run('resume', started.runId);
      assert.equal(resumed.code, 0, resumed.stderr);
      assert.equal(object(resumed.data.result).reviewBase, expected);
      const head = f.git('rev-parse', 'HEAD');
      assert.ok(
        readFileSync(f.trace, 'utf8').includes(
          `git diff ${expected}...${head}`,
        ),
      );
    });
  }
});
await test('恢复后的待审提交脱离固定基准时停止审查', async (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('实现', '实现提交') },
  ]);
  f.git('commit', '--allow-empty', '-qm', '审查基准');
  const base = f.git('rev-parse', 'HEAD');
  const controller = new AbortController();
  const started = await executeWorkflow({
    directory: f.checkout,
    dataRoot: join(f.home, '.sofa'),
    workflow: 'build',
    request: '实施任务',
    signal: controller.signal,
    progress(message) {
      if (message.startsWith('阶段 review-base')) controller.abort();
    },
  });
  assert.equal(started.status, 'interrupted');

  f.git('reset', '--hard', f.base);
  f.git('commit', '--allow-empty', '-qm', '改写后的历史');
  const head = f.git('rev-parse', 'HEAD');
  const resumed = f.run('resume', started.runId);
  assert.equal(resumed.data.status, 'interrupted');
  assert.equal(object(resumed.data.result).reviewBase, base);
  assert.match(String(resumed.data.error), /待审提交.*脱离审查基准/);
  assert.ok(String(resumed.data.error).includes(head));
  assert.ok(String(resumed.data.error).includes(base));
  assert.doesNotMatch(readFileSync(f.trace, 'utf8'), /"role":"reviewer"/);
});

await test('交付仅引用本轮质量证据文件，空输出成功且恢复复用原证据', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('实现', '实现提交') },
    { role: 'reviewer', fail: true },
    { role: 'reviewer', output: review() },
  ]);
  config(f, {
    quality: [
      {
        name: '自定义协议检查',
        command: process.execPath,
        args: [
          '-e',
          'console.log("custom-output"); console.error("custom-warning"); process.exit(7)',
        ],
        passWhen: 'result.exitCode === 7 && stdout.includes("custom-output")',
      },
      {
        name: '任意脚本检查',
        command: process.execPath,
        args: ['-e', 'process.exit(0)'],
      },
    ],
  });
  const first = f.run('build', `实施 ${issue.url}`);
  assert.equal(first.data.status, 'interrupted');
  const before = f.run('show', String(first.data.runId)).data;
  const quality = object(stages(before, 'quality')[0]?.result);
  const checks = array(quality.checks).map(object);
  const input = String(object(stages(before, 'reviewer')[0]?.result).input);
  assert.equal(quality.passed, true);
  assert.equal(checks.length, 2);
  const evidenceReference = input.split('本轮 quality 记录：')[1]?.trim();
  assert.ok(evidenceReference);
  assert.ok(
    evidenceReference.startsWith(
      `~/.sofa/runs/${String(first.data.runId)}/quality-0-`,
    ),
  );
  const evidencePath = join(f.home, evidenceReference.slice(2));
  assert.equal(
    input.slice(input.indexOf('本轮 quality 记录：')),
    `本轮 quality 记录：${evidenceReference}`,
  );
  assert.doesNotMatch(
    input,
    /custom-output|exitObserved|任意脚本检查|自定义协议检查/,
  );
  const contents = readFileSync(evidencePath, 'utf8');
  const evidenceStat = statSync(evidencePath);
  const evidence = object(JSON.parse(contents) as unknown);
  const qualityStage = stages(before, 'quality')[0];
  const attempt = object(array(qualityStage?.attempts).at(-1));
  assert.equal(evidence.runId, first.data.runId);
  assert.equal(evidence.stageId, qualityStage?.id);
  assert.equal(evidence.round, 0);
  assert.equal(evidence.attemptId, attempt.id);
  assert.equal(evidence.passed, true);
  const evidenceChecks = array(evidence.checks).map(object);
  assert.equal(evidenceChecks.length, checks.length);
  for (const [index, check] of evidenceChecks.entries()) {
    const { id, ...record } = check;
    assert.deepEqual(record, checks[index]);
    const command = array(attempt.commands)
      .map(object)
      .find((command) => command.id === id);
    assert.ok(command);
    assert.equal(command.stdout, check.stdout);
    assert.equal(command.stderr, check.stderr);
    assert.deepEqual(command.result, check.result);
    assert.equal(object(check.result).exitObserved, true);
    assert.equal(object(check.result).outputComplete, true);
    assert.equal(check.passed, true);
    assert.equal(input.includes(String(check.stdout)), false);
    assert.equal(input.includes(String(check.stderr)), false);
  }
  assert.equal(object(evidenceChecks[1]?.result).exitCode, 0);
  for (const [index, check] of checks.entries()) {
    for (const stream of ['stdout', 'stderr']) {
      const path = String(check[stream]);
      assert.equal(path, resolve(path));
      assert.ok(path.startsWith(`${String(first.data.logs)}/`));
      assert.equal(input.includes(path), false);
      assert.equal(
        readFileSync(path, 'utf8'),
        stream === 'stdout'
          ? index === 0
            ? 'custom-output\n'
            : ''
          : index === 0
            ? 'custom-warning\n'
            : '',
      );
    }
  }
  config(f, {
    quality: [
      {
        name: '恢复时的新配置不应执行',
        command: process.execPath,
        args: ['-e', 'process.exit(1)'],
      },
    ],
  });
  const guides = join(f.home, '.sofa', 'guides');
  const baseline = readFileSync(join(guides, 'smell-baseline.md'), 'utf8');
  writeFileSync(join(guides, 'smell-baseline.md'), '旧版指南');
  writeFileSync(join(guides, 'local.md'), '本地资料');
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(
    readFileSync(join(guides, 'smell-baseline.md'), 'utf8'),
    baseline,
  );
  assert.equal(readFileSync(join(guides, 'local.md'), 'utf8'), '本地资料');
  const after = f.run('show', String(first.data.runId)).data;
  assert.deepEqual(stages(after, 'quality')[0]?.result, quality);
  assert.equal(array(stages(after, 'quality')[0]?.attempts).length, 1);
  const reviewer = object(stages(after, 'reviewer')[0]?.result);
  assert.ok(String(reviewer.input).startsWith(input));
  assert.ok(
    String(reviewer.input).includes(
      `日志目录：~/.sofa/runs/${String(first.data.runId)}`,
    ),
  );
  assert.equal(readFileSync(evidencePath, 'utf8'), contents);
  assert.equal(statSync(evidencePath).mtimeMs, evidenceStat.mtimeMs);
  assert.equal(statSync(evidencePath).ino, evidenceStat.ino);
  assert.doesNotMatch(String(reviewer.input), /恢复时的新配置不应执行/);
  assert.match(
    String(reviewer.instructions),
    /exitObserved.*false or missing.*unknown/,
  );
  assert.match(
    String(reviewer.instructions),
    /Standards brief[\s\S]*quality evidence[\s\S]*Spec brief[\s\S]*quality evidence/,
  );
});

await test('检查失败不提交或审查；下一轮提交包括失败轮次遗留文件，审查拒绝共享额度', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      threadId: 'builder-session',
      writes: { 'first.txt': '保留' },
      output: builder('第一轮', '不应提交'),
    },
    {
      role: 'builder',
      threadId: 'builder-session',
      writes: { 'second.txt': '修复' },
      output: builder('修复检查', '检查修复提交'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '检查修复提交',
      output: review(false),
    },
    {
      role: 'builder',
      threadId: 'builder-session',
      writes: { 'second.txt': '再次修复' },
      output: builder('修复审查', '审查修复提交'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '审查修复提交',
      output: review(false),
    },
  ]);
  config(f, {
    defaults: { fast: true },
    roles: { reviewer: { fast: false } },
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
  const result = f.run('build', '--issue', issue.url, '限制在当前范围');
  assert.equal(result.code, 1, result.stderr);
  assert.equal(result.data.status, 'completed');
  assert.equal(result.data.acceptance, 'failed');
  assert.equal(readFileSync(join(f.checkout, 'check-count'), 'utf8'), 'xxx');
  assert.equal(f.git('show', 'HEAD~1:first.txt'), '保留');
  const calls = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .filter((entry) => entry.method);
  assert.deepEqual(
    calls.map((entry) => [entry.role, entry.method, entry.threadId]),
    [
      ['builder', 'thread/start', undefined],
      ['builder', 'thread/resume', 'builder-session'],
      ['reviewer', 'thread/start', undefined],
      ['builder', 'thread/resume', 'builder-session'],
      ['reviewer', 'thread/start', undefined],
    ],
  );
  assert.deepEqual(
    calls.map((entry) => entry.serviceTier),
    ['fast', 'fast', 'default', 'fast', 'default'],
  );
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
  for (const stage of [
    ...stages(detail, 'builder'),
    ...stages(detail, 'reviewer'),
  ]) {
    const input = String(object(stage.result).input);
    assert.ok(input.includes(`显式需求引用：${issue.url}`), input);
    assert.ok(input.includes('限制在当前范围'), input);
  }
  for (const stage of stages(detail, 'reviewer')) {
    const input = String(object(stage.result).input);
    assert.match(input, new RegExp(f.base));
    const evidenceReference = input.split('本轮 quality 记录：')[1]?.trim();
    assert.ok(evidenceReference);
    assert.ok(evidenceReference.startsWith('~/.sofa/runs/'));
    const evidencePath = join(f.home, evidenceReference.slice(2));
    const evidence = object(
      JSON.parse(readFileSync(evidencePath, 'utf8')) as unknown,
    );
    assert.equal(evidence.round, stage.round);
    const qualityStage = stages(detail, 'quality').find(
      (quality) => quality.round === stage.round,
    );
    assert.equal(evidence.stageId, qualityStage?.id);
    for (const quality of stages(detail, 'quality')) {
      for (const check of array(object(quality.result).checks).map(object)) {
        assert.equal(input.includes(String(check.stdout)), false);
        assert.equal(input.includes(String(check.stderr)), false);
      }
    }
  }
  config(f, { maxRepairRounds: 9 });
  assert.equal(f.run('resume', String(result.data.runId)).code, 2);
});
await test('提交失败恢复复用 builder 消息和检查，通过后才调用 reviewer', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现' },
      output: builder('实现', '保存的提交消息'),
    },
    {
      role: 'reviewer',
      expectedHeadMessage: '保存的提交消息',
      output: review(),
    },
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
await test('仅用本地 Issue 启动 build，恢复仍交接原需求引用', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('已有实现', '检查已有实现') },
    { role: 'reviewer', fail: true },
    { role: 'reviewer', output: review() },
  ]);
  const path = ' 需求.md ';
  writeFileSync(join(f.checkout, path), '需求正文');
  f.git('add', '--', path);
  f.git('commit', '-qm', '准备需求文件');
  const first = f.run('build', '--issue', path);
  assert.equal(first.data.status, 'interrupted', first.stderr);
  const id = String(first.data.runId);
  const resumed = f.run('resume', id);
  assert.equal(resumed.code, 0, resumed.stderr);
  const detail = f.run('show', id).data;
  for (const role of ['builder', 'reviewer']) {
    const input = String(object(stages(detail, role)[0]?.result).input);
    assert.ok(input.includes(join(realpathSync(f.checkout), path)), input);
  }
});

await test('待审版本与恢复时 HEAD 不一致，拒绝启动 reviewer', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('已有实现', '检查已有实现') },
    { role: 'reviewer', fail: true },
    { role: 'reviewer', output: review() },
  ]);
  const first = f.run('build', '检查已有实现');
  assert.equal(first.data.status, 'interrupted', first.stderr);
  const id = String(first.data.runId);
  f.git('commit', '--allow-empty', '-qm', '外部提交');
  const current = f.git('rev-parse', 'HEAD');
  const resumed = f.run('resume', id);
  assert.equal(resumed.data.status, 'interrupted', resumed.stderr);
  assert.ok(String(resumed.data.error).includes(f.base));
  assert.ok(String(resumed.data.error).includes(current));
  const detail = f.run('show', id).data;
  assert.equal(stages(detail, 'reviewer')[0]?.status, 'interrupted');
});

await test('实现提交后 reviewer 中断，恢复保留最初基准并使用当前角色配置', async (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      writes: { 'feature.txt': '实现' },
      output: builder('实现', '实现提交'),
    },
    { role: 'reviewer', fail: true },
    { role: 'reviewer', expectedHeadMessage: '实现提交', output: review() },
  ]);
  const first = f.run('build', `实施 ${issue.url}`);
  assert.equal(first.data.status, 'interrupted');
  const head = f.git('rev-parse', 'HEAD');
  assert.notEqual(head, f.base);
  writeFileSync(join(f.checkout, 'review-prompt.md'), '本次恢复的新提示词');
  config(f, {
    roles: {
      reviewer: {
        promptFile: 'review-prompt.md',
        model: 'test-model',
        subagents: false,
        reasoningEffort: 'high',
      },
    },
  });
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(object(resumed.data.result).reviewBase, f.base);
  assert.equal(f.git('rev-parse', 'HEAD'), head);
  const { retro, ...detail } = f.run('show', String(first.data.runId)).data;
  assert.deepEqual(retro, { status: 'none', state: null, report: null });
  const web = await startWeb(t, f);
  const path = `/api/runs/${String(first.data.runId)}`;
  assert.deepEqual((await web.get(path)).data, detail);
  const executions = array(detail.executions).map(object);
  for (const stage of array(detail.stages).map(object)) {
    const attempts = array(stage.attempts).map(object);
    if (
      stage.key === 'builder' ||
      stage.key === 'quality' ||
      stage.key === 'implementation-commit'
    ) {
      assert.equal(attempts.length, 1);
      assert.equal(attempts[0]?.executionId, executions[0]?.id);
    }
    if (stage.key !== 'reviewer') continue;
    for (const [index, attempt] of attempts.entries()) {
      const response = await web.get(`${path}/attempts/${String(attempt.id)}`);
      assert.equal(response.status, 200);
      assert.equal(object(response.data.execution).id, executions[index]?.id);
      const record = object(object(response.data.attempt).result);
      if (index === 0) {
        assert.ok(record.error);
        assert.equal(object(record.settings).subagents, true);
        assert.doesNotMatch(String(record.instructions), /本次恢复的新提示词/);
      } else {
        assert.equal(object(record.settings).model, 'test-model');
        assert.equal(object(record.settings).subagents, false);
        assert.equal(object(record.settings).reasoningEffort, 'high');
        assert.match(String(record.instructions), /本次恢复的新提示词/);
        assert.equal(object(record.result).approved, true);
      }
    }
  }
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
          scopeExtensions: [],
          remainingIssues: [],
        },
        builder('完整结果', '无需变动'),
      ],
    },
    { role: 'reviewer', replies: [invalidReview, suggestion] },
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
await test('reviewer 缺少报告原文时纠正，旧审查结果仍可恢复为可读报告', async (t) => {
  const completed = review(false);
  const missingStandards = {
    ...completed,
    standards: { summary: completed.standards.summary, findings: [] },
  };
  const missingSpec = { ...completed, spec: { ...completed.spec, report: '' } };
  const f = setup(
    t,
    [
      { role: 'builder', output: builder('已有实现', '无需改动') },
      { role: 'reviewer', replies: [missingStandards, missingSpec, completed] },
    ],
    0,
  );
  const result = f.run('build', '检查审查报告传递');
  assert.equal(result.data.status, 'completed');
  const detail = f.run('show', String(result.data.runId)).data;
  const record = object(stages(detail, 'reviewer')[0]?.result);
  const turns = array(record.turns).map(object);
  assert.equal(turns.length, 3);
  assert.match(String(turns[0]?.validationError), /standards.report/);
  assert.match(String(turns[1]?.validationError), /spec.report/);
  assert.equal(
    object(object(record.result).spec).report,
    completed.spec.report,
  );
  const { savedAgent } = await import('../dist/modules/execution/saved.js');
  const historical = savedAgent(
    {
      ...record,
      result: {
        ...object(record.result),
        standards: { summary: completed.standards.summary, findings: [] },
        spec: {
          summary: completed.spec.summary,
          findings: completed.spec.findings,
        },
      },
    },
    'reviewer',
  );
  const saved = historical.result;
  assert.ok(saved?.role === 'reviewer');
  assert.equal(saved.standards.report, '规范符合');
  assert.equal(
    saved.spec.report,
    '需求符合\n\n尚缺验收行为\nissue #1 验收条件',
  );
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
await test('scout 可独立运行，quality 命令已移除', (t) => {
  const f = setup(t, [
    {
      role: 'scout',
      output: {
        summary: '调查',
        findings: [{ finding: '已存在功能', evidence: ['README.md'] }],
      },
    },
  ]);
  const scout = f.run('scout', '调查当前实现');
  assert.equal(scout.code, 0, scout.stderr);
  const quality = f.run('quality');
  assert.equal(quality.code, 2);
  assert.match(quality.stderr, /unknown command 'quality'/);
  assert.equal(array(f.run('runs').raw).length, 1);
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
});
await test('进入修复轮次后中断，降低上限仍完成该轮且沿用审查基准', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('初次实现', '初次提交') },
    { role: 'reviewer', output: review(false) },
    { role: 'builder', fail: true },
    { role: 'builder', output: builder('完成已进入的修复', '修复提交') },
    { role: 'reviewer', output: review() },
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
  const calls = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .filter((entry) => entry.role === 'builder' && entry.method);
  assert.deepEqual(
    calls.map((entry) => entry.method),
    ['thread/start', 'thread/resume', 'thread/start'],
  );
});

await test('恢复 run 后审查拒绝仍复用已保存的 builder 会话', (t) => {
  const f = setup(t, [
    {
      role: 'builder',
      threadId: 'saved-builder',
      output: builder('初次实现', '实现'),
    },
    { role: 'reviewer', fail: true },
    { role: 'reviewer', output: review(false) },
    {
      role: 'builder',
      threadId: 'saved-builder',
      output: builder('修复', '修复'),
    },
    { role: 'reviewer', output: review() },
  ]);
  const first = f.run('build', '实现功能');
  assert.equal(first.data.status, 'interrupted');
  const resumed = f.run('resume', String(first.data.runId));
  assert.equal(resumed.code, 0, resumed.stderr);
  const calls = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .filter((entry) => entry.role === 'builder' && entry.method);
  assert.deepEqual(
    calls.map((entry) => [entry.method, entry.threadId]),
    [
      ['thread/start', undefined],
      ['thread/resume', 'saved-builder'],
    ],
  );
});
await test('builder 会话恢复失败记录技术中断，不静默新建会话', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('实现', '实现') },
    { role: 'reviewer', output: review(false) },
    { role: 'builder', threadError: 'session unavailable' },
  ]);
  const result = f.run('build', '实现功能');
  assert.equal(result.data.status, 'interrupted');
  assert.match(String(result.data.error), /session unavailable/);
  const calls = readFileSync(f.trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line) as unknown))
    .filter((entry) => entry.role === 'builder' && entry.method);
  assert.deepEqual(
    calls.map((entry) => entry.method),
    ['thread/start', 'thread/resume'],
  );
});

await test('quality passWhen 覆盖退出码、读取输出且 false 后继续整组检查', (t) => {
  const f = setup(
    t,
    [{ role: 'builder', output: builder('完成', '实现功能') }, ...buildSteps()],
    0,
  );
  config(f, {
    quality: [
      {
        name: '跳过',
        command: process.execPath,
        args: [
          '-e',
          'console.log(JSON.stringify({status:"skipped"})); process.exit(7)',
        ],
        passWhen:
          'JSON.parse(stdout).status !== "failed" && result.exitCode === 7',
      },
      {
        name: '拒绝',
        command: process.execPath,
        args: ['-e', 'console.error("failed")'],
        passWhen: '!stderr.includes("failed")',
      },
      {
        name: '后续',
        command: process.execPath,
        args: ['-e', 'process.exit(0)'],
      },
    ],
  });
  const run = f.run('build', '实施任务');
  assert.equal(run.code, 1, run.stderr);
  assert.equal(run.data.status, 'completed');
  assert.equal(run.data.acceptance, 'failed');
  const result = object(
    object(array(object(run.data.result).checks)[0]).result,
  );
  assert.equal(result.passed, false);
  assert.deepEqual(
    array(result.checks).map((check) => object(check).passed),
    [true, false, true],
  );
  config(f, {
    quality: [
      {
        name: '允许',
        command: process.execPath,
        args: ['-e', 'process.exit(7)'],
        passWhen: 'result.exitCode === 7',
      },
    ],
  });
  f.git('add', 'sofa.json');
  f.git('commit', '-qm', '调整检查');
  assert.equal(f.run('build', '实施任务').code, 0);
});

await test('交付工作流区分配置错误、求值中断及命令启动失败', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'builder', output: builder('完成', '实现功能') },
  ]);
  config(f, {
    quality: [{ name: '语法', command: process.execPath, passWhen: 'result.' }],
  });
  const invalid = f.run('build', '实施任务');
  assert.equal(invalid.code, 2);
  assert.match(invalid.stderr, /passWhen/);
  config(f, {
    quality: [
      {
        name: '求值',
        command: process.execPath,
        args: ['-e', ''],
        passWhen: '1',
      },
    ],
  });
  f.git('add', 'sofa.json');
  f.git('commit', '-qm', '配置求值失败的检查');
  const interrupted = f.run('build', '实施任务');
  assert.equal(interrupted.code, 1, interrupted.stderr);
  assert.equal(interrupted.data.status, 'interrupted');
  const checks = array(object(interrupted.data.result).checks);
  assert.equal(object(object(checks[0]).result).passed, null);
  config(f, {
    quality: [
      {
        name: '启动失败',
        command: 'sofa-nonexistent-check-command',
        passWhen: 'true',
      },
    ],
  });
  f.git('add', 'sofa.json');
  f.git('commit', '-qm', '配置无法启动的检查');
  const failed = f.run('build', '实施任务');
  assert.equal(failed.code, 1, failed.stderr);
  assert.equal(failed.data.status, 'interrupted');
  assert.equal(array(object(failed.data.result).checks).length, 1);
});
