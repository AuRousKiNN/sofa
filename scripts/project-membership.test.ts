import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  InputError,
  loadConfiguration,
  setupConfiguration,
} from '../dist/modules/settings/index.js';
import {
  openHistory,
  openHistoryReader,
} from '../dist/modules/history/index.js';
import * as sofa from '../dist/index.js';
import {
  backgroundCli,
  backgroundReady,
  builder,
  buildSteps,
  config,
  object,
  review,
  setup,
  stages,
} from './fixtures/harness.ts';

function workspace(t: { after(fn: () => void): void }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sofa-project-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

await test('Settings 模板默认按路径归属，显式标识保留中文、内部空格及大小写', (t) => {
  const checkout = workspace(t);
  const { path } = setupConfiguration(checkout);
  const template = JSON.parse(readFileSync(path, 'utf8')) as Record<
    string,
    unknown
  >;
  assert.equal(template.project, null);
  assert.equal(loadConfiguration(checkout).project, null);
  delete template.project;
  writeFileSync(path, JSON.stringify(template));
  assert.equal(loadConfiguration(checkout).project, null);
  for (const project of ['商城 项目', 'Shop', 'shop', '团队/商城']) {
    writeFileSync(path, JSON.stringify({ ...template, project }));
    assert.equal(loadConfiguration(checkout).project, project);
  }
});

function legacyHistory(database: string) {
  const client = new DatabaseSync(database);
  try {
    client.exec(
      readFileSync(
        new URL('./fixtures/history-v2.sql', import.meta.url),
        'utf8',
      ),
    );
    client
      .prepare(
        `INSERT INTO runs (id, workflow, request, checkout, started_at, status, acceptance)
       VALUES ('legacy', 'quality', '{"version":2,"text":null}', '/removed/shop', '2026-01-01T00:00:00.000Z', 'interrupted', 'unknown')`,
      )
      .run();
    client
      .prepare(
        `INSERT INTO executions (id, run_id, attempt, started_at, config, status, cleanup_errors)
       VALUES ('legacy-execution', 'legacy', 1, '2026-01-01T00:00:00.000Z', '{"checkout":"/removed/shop"}', 'interrupted', '[]')`,
      )
      .run();
  } finally {
    client.close();
  }
}

await test('History 只读查询升级前的记录，无需原目录或配置且不修改旧库', (t) => {
  const database = join(workspace(t), 'sofa.db');
  legacyHistory(database);
  const before = readFileSync(database);
  const reader = openHistoryReader(database);
  try {
    assert.equal(reader.detail('legacy')?.project, null);
    assert.equal(reader.detail('legacy')?.checkout, '/removed/shop');
    assert.equal(reader.list('/removed/shop')[0]?.project, null);
    const page = reader.page({
      page: 1,
      pageSize: 10,
      checkout: '/removed/shop',
    });
    assert.equal(page.total, 1);
    assert.equal(page.runs[0]?.project, null);
    assert.deepEqual(reader.projects(), [
      {
        kind: 'checkout',
        id: '/removed/shop',
        runCount: 1,
        checkouts: [{ checkout: '/removed/shop', runCount: 1 }],
      },
    ]);
    assert.deepEqual(
      reader
        .page({
          page: 1,
          pageSize: 10,
          project: { kind: 'checkout', id: '/removed/shop' },
        })
        .runs.map((run) => run.id),
      ['legacy'],
    );
    assert.equal(
      reader.page({
        page: 1,
        pageSize: 10,
        project: { kind: 'explicit', id: '/removed/shop' },
      }).total,
      0,
    );
  } finally {
    reader.close();
  }
  assert.deepEqual(readFileSync(database), before);
});

await test('History 写入升级已知旧库，保留旧归属且已打开的只读连接能看到新归属', (t) => {
  const database = join(workspace(t), 'sofa.db');
  legacyHistory(database);
  const reader = openHistoryReader(database);
  try {
    const before = reader.detail('legacy');
    const history = openHistory(database);
    try {
      assert.deepEqual(history.detail('legacy'), before);
      history.resume({
        runId: 'legacy',
        executionId: 'resumed',
        config: { project: '新项目' },
      });
      history.start({
        runId: 'new',
        executionId: 'new-execution',
        checkout: '/removed/shop',
        project: '新项目',
        workflow: 'quality',
        request: { version: 2, text: null },
        config: {},
        specification: null,
      });
    } finally {
      history.close();
    }
    assert.equal(reader.detail('legacy')?.project, null);
    assert.equal(reader.detail('legacy')?.executions.length, 2);
    assert.equal(reader.detail('new')?.project, '新项目');
    assert.equal(reader.list('/removed/shop').length, 2);
    assert.equal(
      reader
        .page({ page: 1, pageSize: 10 })
        .runs.find((run) => run.id === 'new')?.project,
      '新项目',
    );
  } finally {
    reader.close();
  }
  const reopened = openHistory(database);
  try {
    assert.equal(reopened.detail('legacy')?.project, null);
    assert.equal(reopened.detail('new')?.project, '新项目');
  } finally {
    reopened.close();
  }
});

await test('History 拒绝未知版本或被改动的旧模型并保留原库', (t) => {
  for (const change of [
    'PRAGMA user_version = 1',
    'PRAGMA user_version = 4',
    'ALTER TABLE runs ADD COLUMN unexpected TEXT',
  ]) {
    const database = join(workspace(t), 'sofa.db');
    legacyHistory(database);
    const client = new DatabaseSync(database);
    try {
      client.exec(change);
    } finally {
      client.close();
    }
    const before = readFileSync(database);
    assert.throws(() => openHistoryReader(database), /数据库模型不兼容/);
    assert.throws(() => openHistory(database), /数据库模型不兼容/);
    assert.deepEqual(readFileSync(database), before);
  }
});

await test('Settings 拒绝类型错误、空标识和首尾空白', (t) => {
  const checkout = workspace(t);
  for (const project of [
    1,
    true,
    {},
    [],
    '',
    ' ',
    ' 商城',
    '商城 ',
    '\t商城',
    '商城\n',
    '商\0城',
  ]) {
    writeFileSync(
      join(checkout, 'sofa.json'),
      JSON.stringify({
        version: 1,
        project,
        quality: [{ name: '检查', command: process.execPath }],
      }),
    );
    assert.throws(
      () => loadConfiguration(checkout),
      (error: unknown) => {
        assert.ok(error instanceof InputError);
        assert.match(error.message, /project/);
        return true;
      },
    );
  }
});

await test('History 保存项目与工作区，显式标识相同跨克隆归属相同且与隐式路径可区分', (t) => {
  const database = join(workspace(t), 'sofa.db');
  const history = openHistory(database);
  try {
    for (const [id, checkout, project] of [
      ['main', '/workspace/shop', '商城 项目'],
      ['clone', '/clone/shop', '商城 项目'],
      ['lower', '/workspace/shop', 'shop'],
      ['upper', '/workspace/shop', 'Shop'],
      ['implicit', '/workspace/shop', null],
      ['explicit-path', '/workspace/shop', '/workspace/shop'],
    ] as const) {
      history.start({
        runId: id,
        executionId: `${id}-execution`,
        checkout,
        project,
        workflow: 'quality',
        request: { version: 2, text: null },
        config: {},
        specification: null,
      });
    }
  } finally {
    history.close();
  }
  const reader = openHistoryReader(database);
  try {
    const membership = (id: string) => {
      const run = reader.detail(id);
      assert.ok(run);
      return run.project === null
        ? { kind: 'checkout', id: run.checkout }
        : { kind: 'explicit', id: run.project };
    };
    assert.deepEqual(membership('main'), { kind: 'explicit', id: '商城 项目' });
    assert.deepEqual(membership('clone'), membership('main'));
    assert.notDeepEqual(membership('lower'), membership('upper'));
    assert.notDeepEqual(membership('implicit'), membership('explicit-path'));
    assert.equal(reader.detail('clone')?.checkout, '/clone/shop');
    assert.equal(reader.list('/workspace/shop').length, 5);
    assert.equal(reader.list('/clone/shop')[0]?.project, '商城 项目');
    assert.equal(
      reader.page({ page: 1, pageSize: 10, checkout: '/clone/shop' }).runs[0]
        ?.project,
      '商城 项目',
    );
  } finally {
    reader.close();
  }
});

await test('独立 quality API 已移除，旧运行可查询但不可恢复', async (t) => {
  const dataRoot = workspace(t);
  const signal = new AbortController().signal;
  const options = { dataRoot, signal, progress() {} };
  assert.equal('executeQuality' in sofa, false);
  await assert.rejects(
    Promise.resolve(
      Reflect.apply(sofa.executeWorkflow, undefined, [
        { ...options, directory: dataRoot, workflow: 'quality' },
      ]) as unknown,
    ),
    /工作流不受支持/,
  );
  const database = join(dataRoot, 'sofa.db');
  assert.equal(existsSync(database), false);
  legacyHistory(database);
  await assert.rejects(
    sofa.resumeWorkflow({ ...options, runId: 'legacy' }),
    /历史工作流不支持恢复：quality/,
  );
  const reader = openHistoryReader(database);
  try {
    const run = reader.detail('legacy');
    assert.equal(run?.workflow, 'quality');
    assert.equal(run?.executions.length, 1);
  } finally {
    reader.close();
  }
});

await test('Execution 恢复保留原项目归属，新运行使用当前配置的归属', (t) => {
  const f = setup(t, [
    { role: 'builder', output: builder('完成', '实现功能') },
    { role: 'reviewer', output: review() },
    ...buildSteps(),
  ]);
  const checkout = realpathSync(f.checkout);
  config(f, {
    project: '原项目',
    quality: [
      {
        name: '检查',
        command: process.execPath,
        args: ['-e', ''],
        passWhen: 'JSON.parse("invalid")',
      },
    ],
  });
  const original = f.run('build', '实施任务');
  assert.equal(original.data.status, 'interrupted');
  config(f, {
    project: '新项目',
    quality: [{ name: '检查', command: process.execPath, args: ['-e', ''] }],
  });
  f.git('add', 'sofa.json');
  f.git('commit', '-qm', '更新项目配置');
  const runId = String(original.data.runId);
  const resumed = f.run('resume', runId);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(resumed.data.runId, runId);
  const fresh = f.run('build', '实施任务');
  assert.equal(fresh.code, 0, fresh.stderr);
  const reader = openHistoryReader(join(f.home, '.sofa', 'sofa.db'));
  try {
    const run = reader.detail(runId);
    assert.equal(run?.project, '原项目');
    assert.equal(run?.checkout, checkout);
    assert.equal(run?.executions.length, 2);
    assert.equal(reader.detail(String(fresh.data.runId))?.project, '新项目');
    assert.equal(reader.list(checkout).length, 2);
  } finally {
    reader.close();
  }
});

await test('Execution 未声明项目时记录真实路径，移动目录后原归属仍可查询', (t) => {
  const f = setup(t, [
    { role: 'scout', output: { summary: '调查', findings: [] } },
  ]);
  const checkout = realpathSync(f.checkout);
  const alias = join(f.root, 'alias');
  symlinkSync(checkout, alias);
  const original = f.run('scout', '调查', '--cwd', alias);
  assert.equal(original.code, 0, original.stderr);
  const runId = String(original.data.runId);
  rmSync(alias);
  renameSync(checkout, checkout + '-moved');
  const reader = openHistoryReader(join(f.home, '.sofa', 'sofa.db'));
  try {
    assert.equal(reader.detail(runId)?.checkout, checkout);
    assert.equal(reader.detail(runId)?.project, null);
    assert.equal(reader.list(checkout)[0]?.id, runId);
  } finally {
    reader.close();
  }
});

await test('Execution 与 Locking 按工作区独占，同项目独立克隆并行且各自读取配置', async (t) => {
  const f = setup(
    t,
    [
      { role: 'builder', output: builder('原项目实现', '实现功能') },
      { role: 'builder', output: builder('独立克隆实现', '实现功能') },
      { role: 'reviewer', output: review() },
      ...buildSteps(),
    ],
    0,
  );
  const checkout = realpathSync(f.checkout);
  const clone = join(f.root, 'clone');
  execFileSync('git', ['clone', '--quiet', checkout, clone], { env: f.env });
  const ready = join(f.root, 'ready');
  const release = join(f.root, 'release');
  config(f, {
    project: '商城 项目',
    quality: [
      {
        name: '等待放行',
        command: process.execPath,
        args: [
          '-e',
          `
      const fs = require('node:fs');
      const [ready, release] = process.argv.slice(1);
      const timer = setInterval(() => {
        if (fs.existsSync(release)) clearInterval(timer);
      }, 10);
      fs.writeFileSync(ready, 'ready');
    `,
          ready,
          release,
        ],
      },
    ],
  });
  const cloneConfig = join(clone, 'sofa.json');
  writeFileSync(
    cloneConfig,
    JSON.stringify({
      ...object(JSON.parse(readFileSync(cloneConfig, 'utf8'))),
      project: '商城 项目',
      quality: [
        {
          name: '检查',
          command: process.execPath,
          args: ['-e', ''],
          passWhen: 'false',
        },
      ],
    }),
  );
  f.git('-C', clone, 'add', 'sofa.json');
  f.git(
    '-C',
    clone,
    '-c',
    'user.name=SOFA Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    '配置独立检查',
  );
  const running = backgroundCli(f, t, ['build', '实施任务']);
  await backgroundReady(() => existsSync(ready), 15000);
  const other = f.run('build', '实施任务', '--cwd', clone);
  assert.equal(other.code, 1, other.stderr);
  assert.equal(other.data.status, 'completed');
  const otherRunId = String(other.data.runId);
  const otherDetail = f.run('show', otherRunId).data;
  assert.equal(object(stages(otherDetail, 'quality')[0]?.result).passed, false);
  const alias = join(f.root, 'alias');
  symlinkSync(checkout, alias);
  const competing = f.run('scout', '调查', '--cwd', alias);
  assert.equal(competing.code, 1);
  assert.match(competing.stderr, /checkout 正被使用/);
  const database = join(f.home, '.sofa', 'sofa.db');
  const reader = openHistoryReader(database);
  try {
    assert.equal(reader.list().length, 2);
    assert.equal(reader.list(checkout)[0]?.status, 'running');
    assert.equal(reader.detail(otherRunId)?.project, '商城 项目');
    assert.equal(reader.detail(otherRunId)?.checkout, realpathSync(clone));
  } finally {
    reader.close();
  }
  writeFileSync(release, 'release');
  const completed = await running.result();
  assert.equal(completed.status, 'completed');
  assert.equal(completed.acceptance, 'passed');
  config(f, {
    project: '修改后的项目',
    quality: [{ name: '检查', command: process.execPath, args: ['-e', ''] }],
  });
  f.git('add', 'sofa.json');
  f.git('commit', '-qm', '更新项目配置');
  const next = f.run('build', '实施任务');
  assert.equal(next.code, 0, next.stderr);
  const after = openHistoryReader(database);
  try {
    assert.equal(after.detail(String(completed.runId))?.project, '商城 项目');
    assert.equal(
      after.detail(String(next.data.runId))?.project,
      '修改后的项目',
    );
  } finally {
    after.close();
  }
});
