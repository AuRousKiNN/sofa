import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { git, repository } from './project-support.js';
import { environment } from './runs-cli-support.js';

for (const [source, code] of [
  ['global:quality', 0],
  ['project:quality', 7],
] as const) {
  await test(`3.3 ${source} 真实 CLI 检查${code ? '失败' : '成功'}闭环，结果日志留在本机且零模型调用`, (t) => {
    const env = environment(t);
    const head = git(env.main, 'rev-parse', 'HEAD');
    const testCommand = `console.log('输出开头' + '中'.repeat(6000) + '输出结尾'); console.error('真实 stderr'); process.exit(${code});`;
    env.configure(env.main, testCommand);
    if (code) {
      // 使用实际项目的多检查配置：test 失败后仍须执行全部其他适用检查。
      const checks = Object.fromEntries(
        ['build', 'lint', 'typecheck', 'test'].map((name) => [
          name,
          {
            argv: [
              process.execPath,
              '-e',
              name === 'test' ? testCommand : `console.log('${name} 已执行');`,
            ],
            area: 'backend',
            operation:
              name === 'lint'
                ? 'lint'
                : name === 'typecheck'
                  ? 'typecheck'
                  : 'build',
            timeout_seconds: 5,
          },
        ]),
      );
      env.ok(
        [
          'config',
          'set',
          '--project',
          'quality.checks',
          JSON.stringify(checks),
        ],
        env.main,
      );
      env.ok(
        ['config', 'unset', '--project', 'quality.not_applicable'],
        env.main,
      );
    }
    const result = env.run('实际运行', ['真实请求'], source);
    assert.equal(result.status, code ? 1 : 0, result.stderr);
    assert.match(result.stdout, /engineer\/request：running/);
    assert.match(result.stdout, /code\/quality：running/);
    assert.match(result.stdout, new RegExp(`检查 test.*退出码=${code}`));
    assert.match(result.stdout, /模型调用：0/);
    const details = env.details('实际运行');
    assert.equal(details.run.workflow, source);
    assert.equal(details.run.status, code ? 'fail' : 'success');
    assert.deepEqual(
      details.phases.map((phase) => [
        phase.info.kind,
        phase.info.name,
        phase.status,
      ]),
      [
        ['engineer', 'request', 'success'],
        ['code', 'quality', code ? 'fail' : 'success'],
      ],
    );
    assert.equal(details.checks[0]?.check.exitCode, code);
    assert.equal(details.checks[0]?.check.logsComplete, true);
    if (code) {
      assert.equal(details.checks[0]?.check.name, 'test');
      assert.deepEqual(
        details.checks
          .slice(1)
          .map(({ check }) => [check.name, check.status])
          .sort(),
        [
          ['build', 'passed'],
          ['lint', 'passed'],
          ['typecheck', 'passed'],
        ],
      );
    }
    assert.ok(
      details.contexts[0]?.snapshot.workflowPath.startsWith(
        source === 'global:quality'
          ? join(env.directory, '.sofa/workflow')
          : join(env.main, '.sofa/workflows'),
      ),
    );
    const logs = env.ok(['runs', 'logs', '实际运行']);
    assert.ok(logs.includes('输出开头' + '中'.repeat(6000) + '输出结尾'));
    assert.match(logs, /真实 stderr/);
    if (code) {
      assert.match(logs, /build 已执行/);
      assert.match(logs, /lint 已执行/);
      assert.match(logs, /typecheck 已执行/);
    }
    assert.match(logs, /真实请求/);
    assert.match(logs, code ? /finished fail/ : /finished success/);
    const show = env.ok(['runs', 'show', '实际运行']);
    assert.match(show, /进程 #.*quality:test/);
    assert.match(show, /stdout=/);
    assert.match(show, /事件 #/);
    assert.equal(
      details.processes.some((record) => /codex|agent/i.test(record.kind)),
      false,
    );
    assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
    assert.equal(existsSync(join(env.main, 'reports')), false);
    assert.equal(existsSync(join(env.main, 'specs/executions')), false);
    assert.deepEqual(git(env.main, 'status', '--porcelain'), '');
    assert.deepEqual(env.occupancies(), []);
  });
}

await test('3.3 默认生成新 ID；quality 指定 ID 可顺序复用，查询保留前次失败及本次成功', (t) => {
  const env = environment(t);
  const first = env.cli(['run', 'global:quality', '默认运行'], env.main);
  assert.equal(first.status, 0, first.stderr);
  const id = /运行已开始：([^（\n ]+)/.exec(first.stdout)?.[1];
  assert.ok(id);
  env.configure(env.main, 'process.exit(6)');
  assert.equal(env.run('复用').status, 1);
  const failed = env.details('复用');
  env.configure();
  assert.equal(env.run('复用').status, 0);
  const after = env.details('复用');
  assert.equal(after.run.status, 'success');
  assert.deepEqual(after.phases.slice(0, 2), failed.phases);
  assert.deepEqual(
    after.phases.map((phase) => phase.sequence),
    [1, 2, 3, 4],
  );
  assert.equal(after.contexts.length, 2);
  assert.deepEqual(
    after.events.map((event) => event.status),
    ['running', 'fail', 'running', 'success'],
  );
  const show = env.ok(['runs', 'show', '复用']);
  assert.match(show, /code\/quality：fail/);
  assert.match(show, /code\/quality：success/);
  assert.equal(env.records().length, 2);
});

await test('3.3 请求文件按启动目录读取，--cwd 和关联工作树使用主工作区源码与配置', (t) => {
  const env = environment(t);
  const linked = join(env.directory, '关联树');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  writeFileSync(join(env.directory, 'request.md'), '来自启动目录的请求');
  writeFileSync(join(linked, 'request.md'), '另一份同名请求');
  mkdirSync(join(linked, '.sofa/workflows'), { recursive: true });
  writeFileSync(
    join(linked, '.sofa/workflows/quality.ts'),
    'throw new Error("不得加载关联树的安装")',
  );
  const result = env.run(
    '路径',
    ['request.md', '--cwd', '关联树'],
    'project:quality',
    env.directory,
  );
  assert.equal(result.status, 0, result.stderr);
  const details = env.details('路径');
  assert.deepEqual(details.logs[0]?.payload, { input: '来自启动目录的请求' });
  assert.equal(details.contexts[0]?.snapshot.startupDirectory, env.directory);
  assert.equal(details.run.workspacePath, linked);
  assert.equal(details.contexts[0]?.snapshot.mainWorkspacePath, env.main);
  assert.equal(details.checks[0]?.check.cwd, linked);
  assert.match(env.ok(['runs', 'logs', '路径']), /真实检查:.*关联树/);
  const wrongTree = env.run('路径', ['--cwd', env.main]);
  assert.equal(wrongTree.status, 2);
  assert.match(wrongTree.stderr, /binding-mismatch/);
  assert.deepEqual(env.details('路径').run, details.run);
  mkdirSync(join(linked, 'nested'));
  writeFileSync(join(linked, 'nested/request.md'), '关联树子目录的请求');
  assert.equal(
    env.run(
      '当前关联树',
      ['request.md'],
      'project:quality',
      join(linked, 'nested'),
    ).status,
    0,
  );
  assert.deepEqual(env.details('当前关联树').logs[0]?.payload, {
    input: '关联树子目录的请求',
  });
  assert.equal(env.details('当前关联树').run.workspacePath, linked);
});

for (const failed of [false, true])
  await test(`3.3 新工作树${failed ? '准备失败保留历史与现场' : '准备成功后执行 quality'}，请求和 Git 起点归属正确`, (t) => {
    const env = environment(t);
    const head = git(env.main, 'rev-parse', 'HEAD');
    writeFileSync(join(env.main, '未提交.txt'), '不复制');
    writeFileSync(join(env.directory, 'request.md'), '新树请求来自启动目录');
    env.ok(
      [
        'config',
        'set',
        '--project',
        'workspace.prepare',
        JSON.stringify([
          [
            process.execPath,
            '-e',
            `require('node:fs').writeFileSync('准备现场.txt', process.cwd()); console.log('准备 stdout'); console.error('准备 stderr'); process.exit(${failed ? 9 : 0});`,
          ],
        ]),
      ],
      env.main,
    );
    const target = join(env.directory, '新执行树');
    const result = env.run(
      '新树',
      [
        'request.md',
        '--cwd',
        env.main,
        '--new-worktree',
        '--base',
        head,
        '--branch',
        'new-quality',
        '--worktree-dir',
        '新执行树',
      ],
      'global:quality',
      env.directory,
    );
    assert.equal(result.status, failed ? 1 : 0, result.stderr);
    assert.ok(existsSync(target));
    assert.equal(readFileSync(join(target, '准备现场.txt'), 'utf8'), target);
    assert.equal(existsSync(join(target, '未提交.txt')), false);
    assert.equal(git(target, 'rev-parse', 'HEAD'), head);
    assert.equal(git(env.main, 'rev-parse', 'HEAD'), head);
    const details = env.details('新树');
    assert.equal(details.run.workspacePath, target);
    assert.equal(details.run.status, failed ? 'fail' : 'success');
    assert.equal(details.phases.length, failed ? 0 : 2);
    assert.equal(details.checks.length, failed ? 0 : 1);
    if (!failed) {
      assert.deepEqual(details.logs[0]?.payload, {
        input: '新树请求来自启动目录',
      });
      assert.equal(details.checks[0]?.check.cwd, target);
    }
    const show = env.ok(['runs', 'show', '新树']);
    assert.match(show, /准备现场|prepare/);
    assert.ok(show.includes(target));
    const logs = env.ok(['runs', 'logs', '新树']);
    assert.match(logs, /准备 stdout/);
    assert.match(logs, /准备 stderr/);
    assert.deepEqual(env.occupancies(), []);
  });

await test('无效 quality 配置在新树准入前拒绝，不创建运行、分支或工作树', (t) => {
  const env = environment(t);
  env.ok(
    [
      'config',
      'set',
      '--project',
      'quality.checks.test.argv',
      '["echo","PLACEHOLDER test"]',
    ],
    env.main,
  );
  const result = env.run('拒绝', [
    '说明',
    '--new-worktree',
    '--branch',
    'not-created',
    '--worktree-dir',
    '../not-created',
  ]);
  assert.equal(result.status, 2, result.stderr);
  assert.deepEqual(env.records(), []);
  assert.deepEqual(env.occupancies(), []);
  assert.equal(existsSync(join(env.directory, 'not-created')), false);
  assert.equal(git(env.main, 'branch', '--list', 'not-created'), '');
  assert.equal(existsSync(join(env.directory, '.sofa/projects')), false);
});

await test('空请求文件在准入后记录拒绝原因，不执行阶段或检查', (t) => {
  const env = environment(t);
  writeFileSync(join(env.main, 'empty.md'), '   \n');
  const result = env.run('空请求', ['empty.md']);
  assert.equal(result.status, 2, result.stderr);
  const details = env.details('空请求');
  assert.equal(details.run.status, 'fail');
  assert.deepEqual(details.phases, []);
  assert.deepEqual(details.checks, []);
  assert.match(env.ok(['runs', 'logs', '空请求']), /请求文件不能为空/);
  assert.deepEqual(env.occupancies(), []);
});

await test('3.3 公共参数与工作流选项处于同一层，所选源码帮助不执行入口或检查配置', (t) => {
  const env = environment(t);
  const path = join(env.main, '.sofa/workflows/custom.ts');
  writeFileSync(
    path,
    `export function options(flags) { flags.option('--label <text>', '自定义标签'); }
    export function workspaceAccess(input) { if (input.options.label === '只看帮助') throw new Error('帮助不得运行访问声明'); return 'write'; }
    export default async function run(ctx, input) { await ctx.phase({name:'custom', kind:'engineer',owner:'engineer',description:'记录自定义参数'}, async phase => { phase.log({label: input.options.label, input: input.positionals}); }); return ctx.finish(); }`,
  );
  const result = env.run(
    '自定义',
    ['--label', '标签值', '普通请求', '--cwd', env.main],
    'project:custom',
    env.directory,
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(env.details('自定义').logs[0]?.payload, {
    label: '标签值',
    input: ['普通请求'],
  });
  env.ok(['config', 'unset', '--global', 'quality.checks.test.argv']);
  env.ok(
    ['config', 'unset', '--project', 'quality.checks.test.argv'],
    env.main,
  );
  const before = env.records();
  const help = env.ok(
    [
      'run',
      'project:custom',
      '--label',
      '只看帮助',
      '--new-worktree',
      '--branch',
      'help-only',
      '--help',
    ],
    env.main,
  );
  assert.match(help, /--label/);
  assert.match(help, /--cwd/);
  assert.match(help, /--run-id/);
  assert.deepEqual(env.records(), before);
  assert.equal(git(env.main, 'branch', '--list', 'help-only'), '');
});

await test('3.3 runs list 的项目、关联树、--all 和项目外范围正确，show/logs 跨项目按 ID 查询', (t) => {
  const env = environment(t);
  assert.match(env.ok(['runs', 'list'], env.main), /未发现运行/);
  assert.equal(env.run('项目一').status, 0);
  const other = join(env.directory, 'other');
  repository(other);
  env.ok(['project', 'init'], other);
  env.configure(other);
  assert.equal(
    env.run('项目二', ['第二项目'], 'global:quality', other).status,
    0,
  );
  const linked = join(env.directory, 'linked');
  git(env.main, 'worktree', 'add', '-b', 'linked', linked);
  const projectRuns = env.ok(['runs', 'list'], linked);
  assert.match(projectRuns, /项目一/);
  assert.doesNotMatch(projectRuns, /项目二/);
  const allRuns = env.ok(['runs', 'list', '--all'], env.main);
  assert.match(allRuns, /项目一/);
  assert.match(allRuns, /项目二/);
  assert.match(env.ok(['runs', 'show', '项目一'], other), /engineer\/request/);
  assert.match(env.ok(['runs', 'logs', '项目一'], other), /真实检查/);
});

await test('3.3 运行中可查询持久状态、实际进程和可见日志；资源冲突拒绝且不清理占用', async (t) => {
  const env = environment(t);
  const marker = join(env.directory, 'started'),
    release = join(env.directory, 'release');
  env.configure(
    env.main,
    `const fs=require('node:fs'); console.log('长命令 stdout'); console.error('长命令 stderr'); fs.writeFileSync(${JSON.stringify(marker)}, 'started'); const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);}},20);`,
  );
  const running = env.start('运行中');
  // 测试始终允许命令完成，异常时也等待 CLI 及其子进程收尾。
  const timeout = setTimeout(() => writeFileSync(release, 'deadline'), 20_000);
  try {
    const deadline = Date.now() + 10_000;
    while (!existsSync(marker) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(existsSync(marker), true, running.output());
    assert.match(running.output(), /运行已开始：运行中/);
    const before = env.occupancies();
    assert.equal(before.length, 2);
    const show = env.ok(['runs', 'show', '运行中']);
    assert.match(show, /状态：running/);
    assert.match(show, /code\/quality：running/);
    assert.match(show, /进程 #.*quality:test/);
    assert.match(show, /未记录退出不证明/);
    assert.match(show, /退出码=未知/);
    const logs = env.ok(['runs', 'logs', '运行中']);
    assert.match(logs, /长命令 stdout/);
    assert.match(logs, /长命令 stderr/);
    assert.doesNotMatch(logs, /finished success/);
    assert.equal(env.cli(['runs', 'list']).status, 0);
    const conflict = env.run('冲突');
    assert.equal(conflict.status, 2, conflict.stderr);
    assert.match(conflict.stderr, /资源冲突.*占用运行=运行中.*宿主记录/);
    assert.equal(
      env.records().some((run) => run.runId === '冲突'),
      false,
    );
    assert.deepEqual(env.occupancies(), before);
  } finally {
    writeFileSync(release, 'finish');
    clearTimeout(timeout);
    const result = await running.result;
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(env.details('运行中').run.status, 'success');
  assert.deepEqual(env.occupancies(), []);
});

for (const kind of ['spawn', 'timeout'])
  await test(`3.3 检查${kind === 'spawn' ? '启动失败' : '超时'}返回 1，未知退出码与日志事实可查`, (t) => {
    const env = environment(t);
    env.ok(
      [
        'config',
        'set',
        '--project',
        'quality.checks.test.argv',
        JSON.stringify(
          kind === 'spawn'
            ? [join(env.directory, '不存在的命令')]
            : [
                process.execPath,
                '-e',
                "console.log('超时输出'); setInterval(()=>{},1000);",
              ],
        ),
      ],
      env.main,
    );
    env.ok(
      [
        'config',
        'set',
        '--project',
        'quality.checks.test.timeout_seconds',
        '1',
      ],
      env.main,
    );
    const result = env.run('命令失败');
    assert.equal(result.status, 1, result.stderr);
    const details = env.details('命令失败');
    assert.equal(details.run.status, 'fail');
    assert.equal(details.phases[1]?.status, 'fail');
    assert.equal(
      details.checks[0]?.check.status,
      kind === 'spawn' ? 'not-started' : 'timed-out',
    );
    assert.equal(details.checks[0]?.check.exitCode, null);
    assert.match(env.ok(['runs', 'show', '命令失败']), /退出码=未知/);
    assert.equal(env.cli(['runs', 'logs', '命令失败']).status, 0);
    assert.deepEqual(env.occupancies(), []);
  });

await test('3.3 已保存事实与不可读取的日志分别呈现，日志文件丢失返回 1 且不改写检查结果', (t) => {
  const env = environment(t);
  assert.equal(env.run('缺日志').status, 0);
  const details = env.details('缺日志');
  const path = details.checks[0]?.check.stdoutPath;
  assert.ok(path);
  rmSync(path);
  const logs = env.cli(['runs', 'logs', '缺日志']);
  assert.equal(logs.status, 1);
  assert.match(logs.stderr, /日志不可读取/);
  assert.ok(logs.stderr.includes(path));
  assert.equal(env.cli(['runs', 'show', '缺日志']).status, 0);
  assert.deepEqual(env.details('缺日志').checks, details.checks);
});
