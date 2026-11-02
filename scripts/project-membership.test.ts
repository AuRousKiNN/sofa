import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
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
import {
  executeQuality,
  resumeWorkflow,
} from '../dist/modules/execution/index.js';
import { CheckoutBusyError } from '../dist/modules/locking/index.js';
import { backgroundReady, setup } from './fixtures/harness.ts';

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

function configure(
  checkout: string,
  project: string | null,
  passWhen?: string,
) {
  writeFileSync(
    join(checkout, 'sofa.json'),
    JSON.stringify({
      version: 1,
      project,
      quality: [
        {
          name: '检查',
          command: process.execPath,
          args: ['-e', 'process.exit(0)'],
          passWhen,
        },
      ],
    }),
  );
}

await test('Execution 恢复保留原项目归属，新运行使用当前配置的归属', async (t) => {
  const checkout = workspace(t);
  const dataRoot = workspace(t);
  configure(checkout, '原项目', 'JSON.parse("invalid")');
  const options = {
    directory: checkout,
    dataRoot,
    signal: new AbortController().signal,
    progress() {},
  };
  const original = await executeQuality(options);
  assert.equal(original.status, 'interrupted');
  configure(checkout, '新项目');
  const resumed = await resumeWorkflow({ ...options, runId: original.runId });
  assert.equal(resumed.status, 'completed', resumed.error ?? '');
  assert.equal(resumed.runId, original.runId);
  const fresh = await executeQuality(options);
  assert.equal(fresh.status, 'completed', fresh.error ?? '');
  const reader = openHistoryReader(join(dataRoot, 'sofa.db'));
  try {
    const run = reader.detail(original.runId);
    assert.equal(run?.project, '原项目');
    assert.equal(run?.checkout, checkout);
    assert.equal(run?.executions.length, 2);
    assert.equal(reader.detail(fresh.runId)?.project, '新项目');
    assert.equal(reader.list(checkout).length, 2);
  } finally {
    reader.close();
  }
});

await test('Execution 未声明项目时记录真实路径，移动目录后原归属仍可查询', async (t) => {
  const root = workspace(t);
  const checkout = join(root, 'original');
  const alias = join(root, 'alias');
  const dataRoot = workspace(t);
  mkdirSync(checkout);
  configure(checkout, null);
  const raw = JSON.parse(
    readFileSync(join(checkout, 'sofa.json'), 'utf8'),
  ) as Record<string, unknown>;
  delete raw.project;
  writeFileSync(join(checkout, 'sofa.json'), JSON.stringify(raw));
  symlinkSync(checkout, alias);
  const original = await executeQuality({
    directory: alias,
    dataRoot,
    signal: new AbortController().signal,
    progress() {},
  });
  assert.equal(original.status, 'completed', original.error ?? '');
  rmSync(alias);
  renameSync(checkout, checkout + '-moved');
  const reader = openHistoryReader(join(dataRoot, 'sofa.db'));
  try {
    assert.equal(reader.detail(original.runId)?.checkout, checkout);
    assert.equal(reader.detail(original.runId)?.project, null);
    assert.equal(reader.list(checkout)[0]?.id, original.runId);
  } finally {
    reader.close();
  }
});

await test('Execution 与 Locking 按工作区独占，同项目独立克隆并行且各自读取配置', async (t) => {
  const f = setup(t, []);
  const checkout = realpathSync(f.checkout);
  const clone = join(f.root, 'clone');
  execFileSync('git', ['clone', '--quiet', checkout, clone], { env: f.env });
  const dataRoot = workspace(t);
  const ready = join(f.root, 'ready');
  const release = join(f.root, 'release');
  writeFileSync(
    join(checkout, 'sofa.json'),
    JSON.stringify({
      version: 1,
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
    }),
  );
  configure(clone, '商城 项目', 'false');
  const controller = new AbortController();
  const options = {
    directory: checkout,
    dataRoot,
    signal: controller.signal,
    progress() {},
  };
  const running = executeQuality(options);
  t.after(async () => {
    controller.abort();
    await running;
  });
  await backgroundReady(() => existsSync(ready));
  const other = await executeQuality({ ...options, directory: clone });
  assert.equal(other.status, 'completed', other.error ?? '');
  assert.ok('passed' in other.result);
  assert.equal(other.result.passed, false);
  configure(checkout, '修改后的项目');
  const alias = join(f.root, 'alias');
  symlinkSync(checkout, alias);
  await assert.rejects(
    executeQuality({ ...options, directory: alias }),
    CheckoutBusyError,
  );
  const reader = openHistoryReader(join(dataRoot, 'sofa.db'));
  try {
    assert.equal(reader.list().length, 2);
    assert.equal(reader.list(checkout)[0]?.status, 'running');
    assert.equal(reader.detail(other.runId)?.project, '商城 项目');
    assert.equal(reader.detail(other.runId)?.checkout, realpathSync(clone));
  } finally {
    reader.close();
  }
  writeFileSync(release, 'release');
  const completed = await running;
  assert.equal(completed.status, 'completed', completed.error ?? '');
  assert.ok('passed' in completed.result);
  assert.equal(completed.result.passed, true);
  const next = await executeQuality(options);
  assert.equal(next.status, 'completed', next.error ?? '');
  const after = openHistoryReader(join(dataRoot, 'sofa.db'));
  try {
    assert.equal(after.detail(completed.runId)?.project, '商城 项目');
    assert.equal(after.detail(next.runId)?.project, '修改后的项目');
  } finally {
    after.close();
  }
});
