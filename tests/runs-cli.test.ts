import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { listResourceOccupancies } from '../src/modules/coordination/index.js';
import { getRunDetails, listRuns } from '../src/modules/runs/index.js';
import { openDatabase } from '../src/modules/storage/index.js';
import { git, repository } from './project-support.js';

const cliPath = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const sourcePath = fileURLToPath(new URL('../workflows/', import.meta.url));
function environment(t: TestContext) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'sofa-runs-cli-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const main = join(directory, '中文项目 with spaces');
  repository(main);
  const env = {
    ...process.env,
    HOME: directory,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  function cli(args: readonly string[], cwd = directory) {
    const result = spawnSync(process.execPath, [cliPath, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    return result;
  }
  function ok(args: readonly string[], cwd = directory) {
    const result = cli(args, cwd);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout;
  }
  function configure(
    workspace = main,
    code = "console.log('真实检查:' + process.cwd()); console.error('检查 stderr');",
  ) {
    ok(
      [
        'config',
        'set',
        '--project',
        'quality.checks.test.argv',
        JSON.stringify([process.execPath, '-e', code]),
      ],
      workspace,
    );
    ok(
      [
        'config',
        'set',
        '--project',
        'quality.not_applicable',
        JSON.stringify({
          lint: '无 lint 规则',
          typecheck: '无类型源码',
          build: '无构建产物',
        }),
      ],
      workspace,
    );
  }
  function database() {
    return openDatabase({
      scope: 'global',
      path: join(directory, '.sofa/sofa.db'),
      busyTimeoutMs: 5000,
    });
  }
  function details(id: string) {
    const db = database();
    try {
      const detail = getRunDetails(db, id);
      assert.ok(detail);
      return detail;
    } finally {
      db.close();
    }
  }
  function occupancies() {
    const db = database();
    try {
      return listResourceOccupancies(db);
    } finally {
      db.close();
    }
  }
  function records() {
    const db = database();
    try {
      return listRuns(db);
    } finally {
      db.close();
    }
  }
  function run(
    id: string,
    args: readonly string[] = ['检查说明'],
    source = 'global:quality',
    cwd = main,
  ) {
    return cli(['run', source, '--run-id', id, ...args], cwd);
  }
  function start(id: string, args: readonly string[] = ['长检查']) {
    const child = spawn(
      process.execPath,
      [cliPath, 'run', 'global:quality', '--run-id', id, ...args],
      { cwd: main, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '',
      stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    const result = new Promise<{
      status: number | null;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (status, signal) => {
        if (signal) reject(new Error('测试 CLI 被信号终止:' + signal));
        else resolve({ status, stdout, stderr });
      });
    });
    return { child, result, output: () => stdout };
  }
  ok(['project', 'init'], main);
  function install(path: string) {
    mkdirSync(join(path, 'common'), { recursive: true });
    writeFileSync(join(path, 'package.json'), '{"type":"module"}');
    cpSync(join(sourcePath, 'quality.ts'), join(path, 'quality.ts'));
    cpSync(
      join(sourcePath, 'common/request.ts'),
      join(path, 'common/request.ts'),
    );
  }
  install(join(directory, '.sofa/workflow'));
  install(join(main, '.sofa/workflows'));
  configure();
  return {
    directory,
    main,
    cli,
    ok,
    configure,
    database,
    details,
    occupancies,
    records,
    run,
    start,
  };
}

for (const source of ['global:quality', 'project:quality']) {
  for (const code of [0, 7]) {
    await test(`3.3 ${source} 真实 CLI 检查${code ? '失败' : '成功'}闭环，结果日志留在本机且零模型调用`, (t) => {
      const env = environment(t);
      const head = git(env.main, 'rev-parse', 'HEAD');
      env.configure(
        env.main,
        `console.log('输出开头' + '中'.repeat(6000) + '输出结尾'); console.error('真实 stderr'); process.exit(${code});`,
      );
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
  assert.equal(env.run('选项形式文本', ['--', '--help']).status, 0);
  assert.deepEqual(env.details('选项形式文本').logs[0]?.payload, {
    input: '--help',
  });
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

await test('3.3 来源、未知参数、配置和工作区预检拒绝均为 2，不创建运行或业务工作树', (t) => {
  const env = environment(t);
  for (const source of [
    'quality',
    'unknown:quality',
    'global:missing',
    'project:missing',
  ]) {
    const result = env.run('拒绝', ['说明'], source);
    assert.equal(result.status, 2, result.stderr);
  }
  for (const args of [
    ['说明', '--unknown'],
    ['说明', '--branch', '不创建'],
    ['说明', '--cwd', '不存在的树'],
    ['说明', '--run-id', '..'],
  ]) {
    const result = env.run('拒绝', args);
    assert.equal(result.status, 2, result.stderr);
  }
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
  assert.equal(
    env.run('拒绝', [
      '说明',
      '--new-worktree',
      '--branch',
      'not-created',
      '--worktree-dir',
      '../not-created',
    ]).status,
    2,
  );
  rmSync(join(env.directory, '.sofa/workflow/quality.ts'));
  assert.equal(env.run('缺少全局源码').status, 2);
  assert.equal(
    existsSync(join(env.directory, '.sofa/workflow/quality.ts')),
    false,
  );
  assert.equal(existsSync(join(env.main, '.sofa/workflows/quality.ts')), true);
  assert.deepEqual(env.records(), []);
  assert.equal(existsSync(join(env.directory, 'not-created')), false);
  assert.equal(git(env.main, 'branch', '--list', 'not-created'), '');
  assert.equal(existsSync(join(env.directory, '.sofa/projects')), false);
  assert.deepEqual(env.occupancies(), []);
  env.ok(['config', 'unset', '--global', 'quality.checks.test.argv']);
  env.ok(
    ['config', 'unset', '--project', 'quality.checks.test.argv'],
    env.main,
  );
  assert.equal(env.run('缺少命令').status, 2);
  assert.deepEqual(env.records(), []);
});

await test('3.3 业务输入校验为 2，保存拒绝原因，未产生阶段、检查或模型进程', (t) => {
  const env = environment(t);
  writeFileSync(join(env.main, 'empty.md'), '   \n');
  for (const [index, args] of [
    [],
    [''],
    ['一', '二'],
    ['empty.md'],
  ].entries()) {
    const id = `输入-${index}`;
    const result = env.run(id, args);
    assert.equal(result.status, 2, result.stderr);
    const details = env.details(id);
    assert.equal(details.run.status, 'fail');
    assert.equal(details.phases.length, 0);
    assert.equal(details.checks.length, 0);
    assert.match(
      env.ok(['runs', 'logs', id]),
      /quality 需要一个非空请求|请求文件不能为空/,
    );
    assert.deepEqual(env.occupancies(), []);
  }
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
  assert.match(
    env.ok(['run', 'global:quality', '--help']),
    /sofa run global:quality/,
  );
  assert.match(env.ok(['run', '--help']), /--new-worktree/);
  assert.match(env.ok(['runs', '--help']), /logs/);
  assert.deepEqual(env.records(), before);
  assert.equal(git(env.main, 'branch', '--list', 'help-only'), '');
  assert.equal(env.cli(['runs', 'show', 'missing']).status, 2);
  assert.equal(env.cli(['runs', 'logs', 'missing']).status, 2);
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
  for (const [args, cwd] of [
    [['runs', 'list'], env.main],
    [['runs', 'list'], linked],
    [['runs', 'list', '--cwd', env.main], env.directory],
  ] as const) {
    const output = env.ok(args, cwd);
    assert.match(output, /项目一/);
    assert.doesNotMatch(output, /项目二/);
  }
  for (const [args, cwd] of [
    [['runs', 'list'], env.directory],
    [['runs', 'list', '--all'], env.main],
  ] as const) {
    const output = env.ok(args, cwd);
    assert.match(output, /项目一/);
    assert.match(output, /项目二/);
  }
  assert.match(env.ok(['runs', 'show', '项目一'], other), /engineer\/request/);
  assert.match(env.ok(['runs', 'logs', '项目一'], other), /真实检查/);
  assert.equal(env.cli(['runs', 'list', '--cwd', '.']).status, 2);
  assert.equal(env.cli(['runs', 'list', '--cwd', env.main, '--all']).status, 2);
  const uninitialized = join(env.directory, 'uninitialized');
  repository(uninitialized);
  assert.equal(env.cli(['runs', 'list'], uninitialized).status, 2);
  assert.match(env.ok(['runs', 'list', '--all'], uninitialized), /项目二/);
  assert.equal(existsSync(join(uninitialized, '.sofa')), false);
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

await test('3.3 结束事实未提交时 CLI 返回 1，查询保存成功检查、独立收尾错误和遗留占用', async (t) => {
  const env = environment(t);
  const marker = join(env.directory, 'started'),
    release = join(env.directory, 'release');
  env.configure(
    env.main,
    `const fs=require('node:fs'); fs.writeFileSync(${JSON.stringify(marker)}, 'started'); const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);}},20);`,
  );
  const db = env.database();
  const running = env.start('未提交');
  const timeout = setTimeout(() => writeFileSync(release, 'deadline'), 20_000);
  let injected = false;
  try {
    const deadline = Date.now() + 10_000;
    while (!existsSync(marker) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(existsSync(marker), true, running.output());
    // 普通启动会拒绝 schema 漂移；运行已经打开连接后再注入结束写入故障。
    db.db.run(
      sql`CREATE TRIGGER reject_finish BEFORE INSERT ON run_events WHEN NEW.kind = 'finished' BEGIN SELECT RAISE(ABORT, '结束事务测试失败'); END`,
    );
    injected = true;
    writeFileSync(release, 'finish');
    const result = await running.result;
    assert.equal(result.status, 1);
    assert.match(result.stdout, /最终结果未提交/);
    assert.match(result.stderr, /收尾错误/);
    assert.match(result.stderr, /运行详情查询失败/);
    assert.match(result.stderr, /保留占用/);
    db.db.run(sql`DROP TRIGGER reject_finish`);
    injected = false;
    const details = env.details('未提交');
    assert.equal(details.run.status, 'running');
    assert.equal(details.checks[0]?.check.status, 'passed');
    assert.equal(details.events.length, 1);
    assert.ok(
      details.diagnostics.some(
        (diagnostic) =>
          diagnostic.kind === 'cleanup' &&
          diagnostic.location === 'finish-transaction',
      ),
    );
    assert.equal(env.occupancies().length, 2);
    const show = env.ok(['runs', 'show', '未提交']);
    assert.match(show, /cleanup\/finish-transaction/);
    assert.match(show, /running/);
    assert.match(show, /检查 test.*passed/);
  } finally {
    writeFileSync(release, 'finish');
    clearTimeout(timeout);
    await running.result;
    if (injected) db.db.run(sql`DROP TRIGGER reject_finish`);
    db.close();
  }
});
