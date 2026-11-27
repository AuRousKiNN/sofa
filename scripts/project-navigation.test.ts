import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { serveHistory } from '../dist/modules/web/index.js';
import { array, object } from './fixtures/harness.ts';
import { mountWebApp } from './fixtures/web-app.ts';
import {
  openHistory,
  openHistoryReader,
} from '../dist/modules/history/index.js';

function dataset(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), 'sofa-navigation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const database = join(root, 'sofa.db');
  const unused = join(root, 'unused');
  mkdirSync(unused);
  writeFileSync(join(unused, 'sofa.json'), '{"version":1,"project":"未运行"}');
  const history = openHistory(database);
  try {
    for (const [id, checkout, project] of [
      ['main-1', '/removed/main/shop', '商城 项目'],
      ['main-2', '/removed/main/shop', '商城 项目'],
      ['clone', '/removed/clone/shop', '商城 项目'],
      ['changed', '/removed/main/shop', '新项目'],
      ['old-path', '/removed/main/shop', null],
      ['same-name', '/removed/other/shop', null],
      ['explicit-path', '/removed/main/shop', '/removed/main/shop'],
      ['lower', '/removed/main/shop', 'shop'],
      ['upper', '/removed/main/shop', 'Shop'],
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
  return { root, database };
}

await test('History 从运行归属汇总项目和工作区，项目与路径交集计数对应运行 ID', (t) => {
  const { database } = dataset(t);
  const reader = openHistoryReader(database);
  try {
    const projects = reader.projects();
    assert.deepEqual(projects, [
      {
        kind: 'checkout',
        id: '/removed/main/shop',
        runCount: 1,
        checkouts: [{ checkout: '/removed/main/shop', runCount: 1 }],
      },
      {
        kind: 'checkout',
        id: '/removed/other/shop',
        runCount: 1,
        checkouts: [{ checkout: '/removed/other/shop', runCount: 1 }],
      },
      {
        kind: 'explicit',
        id: '/removed/main/shop',
        runCount: 1,
        checkouts: [{ checkout: '/removed/main/shop', runCount: 1 }],
      },
      {
        kind: 'explicit',
        id: 'Shop',
        runCount: 1,
        checkouts: [{ checkout: '/removed/main/shop', runCount: 1 }],
      },
      {
        kind: 'explicit',
        id: 'shop',
        runCount: 1,
        checkouts: [{ checkout: '/removed/main/shop', runCount: 1 }],
      },
      {
        kind: 'explicit',
        id: '商城 项目',
        runCount: 3,
        checkouts: [
          { checkout: '/removed/clone/shop', runCount: 1 },
          { checkout: '/removed/main/shop', runCount: 2 },
        ],
      },
      {
        kind: 'explicit',
        id: '新项目',
        runCount: 1,
        checkouts: [{ checkout: '/removed/main/shop', runCount: 1 }],
      },
    ]);
    for (const project of projects) {
      const all = reader.page({ page: 1, pageSize: 10, project });
      assert.equal(all.total, project.runCount);
      for (const checkout of project.checkouts) {
        const selected = reader.page({
          page: 1,
          pageSize: 10,
          project,
          checkout: checkout.checkout,
        });
        assert.equal(selected.total, checkout.runCount);
      }
    }
    const ids = (
      project: { kind: 'explicit' | 'checkout'; id: string },
      checkout?: string,
    ) =>
      reader
        .page({
          page: 1,
          pageSize: 10,
          project,
          ...(checkout ? { checkout } : {}),
        })
        .runs.map((run) => run.id)
        .sort();
    assert.deepEqual(ids({ kind: 'explicit', id: '商城 项目' }), [
      'clone',
      'main-1',
      'main-2',
    ]);
    assert.deepEqual(
      ids({ kind: 'explicit', id: '商城 项目' }, '/removed/main/shop'),
      ['main-1', 'main-2'],
    );
    assert.deepEqual(
      ids({ kind: 'explicit', id: '新项目' }, '/removed/main/shop'),
      ['changed'],
    );
    assert.deepEqual(ids({ kind: 'checkout', id: '/removed/main/shop' }), [
      'old-path',
    ]);
    assert.deepEqual(ids({ kind: 'explicit', id: '/removed/main/shop' }), [
      'explicit-path',
    ]);
    assert.deepEqual(
      ids({ kind: 'explicit', id: '商城 项目' }, '/removed/other/shop'),
      [],
    );
    assert.deepEqual(ids({ kind: 'explicit', id: '未运行' }), []);
    assert.deepEqual(
      reader
        .list('/removed/main/shop')
        .map((run) => run.id)
        .sort(),
      [
        'changed',
        'explicit-path',
        'lower',
        'main-1',
        'main-2',
        'old-path',
        'upper',
      ],
    );
    assert.equal(
      reader.page({ page: 1, pageSize: 10, checkout: '/removed/main/shop' })
        .total,
      7,
    );
  } finally {
    reader.close();
  }
});

async function startServer(
  t: { after(fn: () => Promise<void>): void },
  databasePath: string,
) {
  const controller = new AbortController();
  let ready!: (url: string) => void;
  const address = new Promise<string>((resolve) => {
    ready = resolve;
  });
  const serving = serveHistory({
    databasePath,
    port: 0,
    signal: controller.signal,
    ready,
  });
  t.after(async () => {
    controller.abort();
    await serving;
  });
  const url = await Promise.race([
    address,
    serving.then(() => {
      throw new Error('Web 提前退出');
    }),
  ]);
  return {
    url,
    async get(path: string) {
      const response = await fetch(url + path, {
        signal: AbortSignal.timeout(3000),
      });
      return { status: response.status, data: object(await response.json()) };
    },
  };
}

await test('Web 项目筛选与工作区相交，旧 checkout 查询仍返回跨项目历史', async (t) => {
  const { database } = dataset(t);
  const web = await startServer(t, database);
  const query = new URLSearchParams({
    projectKind: 'explicit',
    project: '商城 项目',
  });
  const all = await web.get(`/api/runs?${query.toString()}`);
  assert.equal(all.status, 200);
  assert.equal(all.data.total, 3);
  assert.deepEqual(
    array(all.data.runs)
      .map((run) => object(run).id)
      .sort(),
    ['clone', 'main-1', 'main-2'],
  );
  const reader = openHistoryReader(database);
  try {
    assert.deepEqual(
      (await web.get('/api/projects')).data.projects,
      reader.projects(),
    );
  } finally {
    reader.close();
  }
  query.set('checkout', '/removed/main/shop');
  query.set('pageSize', '1');
  const first = await web.get(`/api/runs?${query.toString()}`);
  query.set('page', '2');
  const second = await web.get(`/api/runs?${query.toString()}`);
  assert.equal(first.data.total, 2);
  assert.equal(second.data.total, 2);
  assert.deepEqual(
    [...array(first.data.runs), ...array(second.data.runs)]
      .map((run) => object(run).id)
      .sort(),
    ['main-1', 'main-2'],
  );
  for (const [kind, project, checkout, expected] of [
    ['explicit', '新项目', '/removed/main/shop', ['changed']],
    ['checkout', '/removed/main/shop', '/removed/main/shop', ['old-path']],
    ['explicit', '/removed/main/shop', '/removed/main/shop', ['explicit-path']],
    ['explicit', '商城 项目', '/removed/other/shop', []],
  ] as const) {
    const params = new URLSearchParams({
      projectKind: kind,
      project,
      checkout,
    });
    const result = await web.get(`/api/runs?${params.toString()}`);
    assert.equal(result.status, 200);
    assert.equal(result.data.total, expected.length);
    assert.deepEqual(
      array(result.data.runs).map((run) => object(run).id),
      expected,
    );
  }
  const legacy = await web.get('/api/runs?checkout=%2Fremoved%2Fmain%2Fshop');
  assert.equal(legacy.status, 200);
  assert.equal(legacy.data.total, 7);
  assert.deepEqual(
    array(legacy.data.runs)
      .map((run) => object(run).id)
      .sort(),
    [
      'changed',
      'explicit-path',
      'lower',
      'main-1',
      'main-2',
      'old-path',
      'upper',
    ],
  );
  for (const invalid of [
    'project=商城',
    'projectKind=explicit',
    'projectKind=other&project=商城',
    'projectKind=explicit&project=',
    'projectKind=explicit&project=%20商城',
    'projectKind=explicit&project=商城%00',
    'projectKind=checkout&project=relative',
    'projectKind=explicit&project=a&project=b',
    'projectKind=explicit&projectKind=checkout&project=a',
  ]) {
    const response = await web.get(`/api/runs?${invalid}`);
    assert.equal(response.status, 400, invalid);
    assert.equal(object(response.data.error).code, 'invalid_query');
  }
});

await test('页面支持显式与隐式项目切换、工作区交集筛选及旧 checkout 路径历史链接', async (t: TestContext) => {
  const { database } = dataset(t);
  const web = await startServer(t, database);
  const page = await mountWebApp(t, { url: web.url });
  const runIds = () =>
    [
      ...new Set(
        page
          .links()
          .filter((link) => link.href.startsWith('/runs/'))
          .map((link) =>
            decodeURIComponent(
              new URL(link.href, web.url).pathname.slice('/runs/'.length),
            ),
          ),
      ),
    ].sort();

  await page.waitFor(() => runIds().length === 9, {
    label: '首屏加载全部 9 条运行',
  });

  // 打开项目切换器并选择多工作区显式项目「商城 项目」
  page.clickButton('切换项目范围');
  await page.waitFor(
    () => page.links().some((link) => link.text.includes('商城 项目')),
    { label: '项目切换器展示显式项目 商城 项目' },
  );
  const projectLink = page
    .links()
    .find((link) => link.text.includes('商城 项目'));
  assert.ok(projectLink);
  assert.match(projectLink.text, /商城 项目.*3/);
  page.clickElement(projectLink.element);
  await page.waitFor(() => runIds().join(',') === 'clone,main-1,main-2', {
    label: '切换显式项目后仅展示其 3 条运行',
  });

  // 多工作区显式项目展示工作区子筛选，点击 /removed/main/shop 验证交集筛选与详情链接透传参数
  const workspaceLink = page.links().find((link) => {
    const params = new URL(link.href, web.url).searchParams;
    return (
      params.get('projectKind') === 'explicit' &&
      params.get('project') === '商城 项目' &&
      params.get('checkout') === '/removed/main/shop'
    );
  });
  assert.ok(workspaceLink, '多工作区显式项目应提供工作区子筛选链接');
  page.clickElement(workspaceLink.element);
  await page.waitFor(() => runIds().join(',') === 'main-1,main-2', {
    label: '选择工作区交集筛选后仅展示 main-1 与 main-2',
  });
  assert.match(page.text(), /共 2 条/);
  assert.match(page.text(), /\/removed\/main\/shop/);
  for (const link of page
    .links()
    .filter((item) => item.href.startsWith('/runs/'))) {
    const params = new URL(link.href, web.url).searchParams;
    assert.equal(params.get('projectKind'), 'explicit');
    assert.equal(params.get('project'), '商城 项目');
    assert.equal(params.get('checkout'), '/removed/main/shop');
  }

  // 切换到其他显式项目时自动清空工作区 checkout 参数
  page.clickButton('切换项目范围');
  const otherProject = page
    .links()
    .find(
      (link) =>
        new URL(link.href, web.url).searchParams.get('project') === '新项目',
    );
  assert.ok(otherProject);
  assert.equal(
    new URL(otherProject.href, web.url).searchParams.has('checkout'),
    false,
  );
  page.clickElement(otherProject.element);
  await page.waitFor(() => runIds().join(',') === 'changed', {
    label: '切换至新项目后仅展示 changed',
  });

  // 切换到隐式按路径单列项目（projectKind=checkout）
  page.clickButton('切换项目范围');
  const implicitProject = page.links().find((link) => {
    const params = new URL(link.href, web.url).searchParams;
    return (
      params.get('projectKind') === 'checkout' &&
      params.get('project') === '/removed/main/shop'
    );
  });
  assert.ok(implicitProject, '项目切换器应列出按路径单列的隐式项目');
  page.clickElement(implicitProject.element);
  await page.waitFor(() => runIds().join(',') === 'old-path', {
    label: '切换至隐式路径项目后仅展示 old-path',
  });

  // 兼容旧 ?checkout= 跨项目路径历史链接
  page.navigate('/?checkout=%2Fremoved%2Fmain%2Fshop');
  await page.waitFor(
    () =>
      runIds().join(',') ===
      'changed,explicit-path,lower,main-1,main-2,old-path,upper',
    { label: '旧 ?checkout= 链接展示跨项目 7 条历史运行' },
  );
  assert.match(page.text(), /共 7 条/);
  assert.match(page.text(), /路径历史/);

  // 切回全部项目恢复全量 9 条运行
  page.clickButton('切换项目范围');
  const all = page.links().find((link) => link.text.includes('全部项目'));
  assert.ok(all);
  page.clickElement(all.element);
  await page.waitFor(() => runIds().length === 9, {
    label: '切回全部项目后恢复全部 9 条运行',
  });
  assert.deepEqual(page.uncaughtErrors, []);
});

await test('Web 与页面直接浏览 v2 历史和旧链接，按路径归组且保留原库', async (t: TestContext) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-legacy-navigation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const database = join(root, 'sofa.db');
  const client = new DatabaseSync(database);
  try {
    client.exec(
      readFileSync(
        new URL('./fixtures/history-v2.sql', import.meta.url),
        'utf8',
      ),
    );
    client.exec(`INSERT INTO runs (id, workflow, request, checkout, started_at, status, acceptance)
      VALUES ('legacy', 'quality', '{"version":2,"text":null}', '/removed/shop',
        '2026-01-01T00:00:00.000Z', 'interrupted', 'unknown')`);
  } finally {
    client.close();
  }
  const before = readFileSync(database);
  const web = await startServer(t, database);
  assert.deepEqual((await web.get('/api/projects')).data.projects, [
    {
      kind: 'checkout',
      id: '/removed/shop',
      runCount: 1,
      checkouts: [{ checkout: '/removed/shop', runCount: 1 }],
    },
  ]);
  const page = await mountWebApp(t, {
    url: web.url,
    path: '/?checkout=%2Fremoved%2Fshop',
  });
  await page.waitFor(
    () => page.links().some((link) => link.href.startsWith('/runs/legacy')),
    { label: 'v2 历史旧链接加载 legacy 运行' },
  );
  assert.match(page.text(), /共 1 条/);
  assert.match(page.text(), /路径历史/);

  page.clickButton('切换项目范围');
  const project = page
    .links()
    .find(
      (link) =>
        new URL(link.href, web.url).searchParams.get('projectKind') ===
        'checkout',
    );
  assert.ok(project);
  assert.match(project.text, /\/removed\/shop/);
  page.clickElement(project.element);
  await page.waitFor(
    () =>
      page
        .links()
        .some((link) =>
          link.href.startsWith('/runs/legacy?projectKind=checkout'),
        ),
    { label: '按路径归组切换后详情链接携带 projectKind=checkout' },
  );
  assert.match(page.text(), /共 1 条/);
  const explicit = await web.get(
    '/api/runs?projectKind=explicit&project=%2Fremoved%2Fshop',
  );
  assert.equal(explicit.status, 200);
  assert.equal(explicit.data.total, 0);
  assert.deepEqual(page.uncaughtErrors, []);
  assert.deepEqual(readFileSync(database), before);
});

await test('Web 的隐式项目身份保留工作区真实路径末尾的空格', async (t) => {
  const { database } = dataset(t);
  const history = openHistory(database);
  try {
    history.start({
      runId: 'space-path',
      executionId: 'space-path-execution',
      checkout: '/removed/shop ',
      project: null,
      workflow: 'quality',
      request: { version: 2, text: null },
      config: {},
      specification: null,
    });
  } finally {
    history.close();
  }
  const web = await startServer(t, database);
  const result = await web.get(
    '/api/runs?projectKind=checkout&project=%2Fremoved%2Fshop%20&checkout=%2Fremoved%2Fshop%20',
  );
  assert.equal(result.status, 200);
  assert.equal(result.data.total, 1);
  assert.deepEqual(
    array(result.data.runs).map((run) => object(run).id),
    ['space-path'],
  );
});
