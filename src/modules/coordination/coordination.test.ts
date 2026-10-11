import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { sql } from 'drizzle-orm';
import { createProcessScope } from '../processes/index.js';
import type { ProcessClosure, ProcessScope } from '../processes/index.js';
import { openDatabase } from '../storage/index.js';
import {
  acquireResources,
  releaseResources,
  listResourceOccupancies,
} from './index.js';
import type { ResourceAccess, ResourceRequest } from './index.js';

function environment(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-coordination-'));
  const database = openDatabase({
    scope: 'global',
    path: join(directory, 'global.db'),
  });
  const scopes: ProcessScope[] = [];
  t.after(async () => {
    for (const scope of scopes) await scope.close({ force: true });
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    database,
    directory,
    scope(runId: string) {
      const scope = createProcessScope({ database, runId });
      scopes.push(scope);
      return scope;
    },
    workspace(
      access: ResourceAccess,
      projectId = '项目一',
      path = join(directory, 'tree'),
    ): ResourceRequest {
      return { resource: { kind: 'workspace', projectId, path }, access };
    },
  };
}

for (const [first, second, expected] of [
  ['read', 'read', 'acquired'],
  ['read', 'write', 'conflict'],
  ['write', 'read', 'conflict'],
  ['write', 'write', 'conflict'],
] as const) {
  await test(`同树 ${first}/${second} 兼容规则`, (t) => {
    const env = environment(t);
    const firstScope = env.scope('运行一');
    const secondScope = env.scope('运行二');
    const initial = acquireResources(env.database, {
      host: firstScope.host,
      resources: [env.workspace(first)],
    });
    assert.equal(initial.status, 'acquired');
    const result = acquireResources(env.database, {
      host: secondScope.host,
      resources: [env.workspace(second)],
    });
    assert.equal(result.status, expected);
    if (result.status === 'conflict') {
      assert.equal(result.conflicts.length, 1);
      assert.equal(result.conflicts[0]?.occupancy.runId, '运行一');
      assert.equal(
        result.conflicts[0]?.occupancy.hostProcessId,
        firstScope.host.id,
      );
      assert.equal(result.conflicts[0]?.requested.access, second);
      assert.equal(listResourceOccupancies(env.database).length, 2);
    }
  });
}

await test('同 ID 在不同工作树和项目仍互斥，只读也不例外', (t) => {
  const env = environment(t);
  const first = env.scope('相同运行');
  const second = env.scope('相同运行');
  acquireResources(env.database, {
    host: first.host,
    resources: [env.workspace('read')],
  });
  const result = acquireResources(env.database, {
    host: second.host,
    resources: [env.workspace('read', '项目二', join(env.directory, 'other'))],
  });
  assert.equal(result.status, 'conflict');
  if (result.status === 'conflict')
    assert.equal(result.conflicts[0]?.requested.resourceKind, 'run');
  assert.equal(listResourceOccupancies(env.database).length, 2);
});

await test('跨树及跨项目并行，资源按种类、项目和键区分', (t) => {
  const env = environment(t);
  const requests: ResourceRequest[][] = [
    [env.workspace('write')],
    [env.workspace('write', '项目一', join(env.directory, 'other'))],
    [env.workspace('write', '项目二')],
    [
      {
        resource: {
          kind: 'document',
          projectId: '项目一',
          path: join(env.directory, 'tree'),
        },
        access: 'write',
      },
    ],
  ];
  for (const [index, resources] of requests.entries()) {
    const scope = env.scope(`运行${index}`);
    assert.equal(
      acquireResources(env.database, { host: scope.host, resources }).status,
      'acquired',
    );
  }
});

await test('共享安装与验收历史只按实际资源互斥，不扩大为项目全局串行', (t) => {
  const env = environment(t);
  const installation: ResourceRequest = {
    resource: { kind: 'installation', projectId: '项目一' },
    access: 'read',
  };
  const acceptance: ResourceRequest = {
    resource: {
      kind: 'acceptance-history',
      projectId: '项目一',
      key: 'login_query',
    },
    access: 'write',
  };
  const shared: ResourceRequest[] = [
    { resource: { kind: 'installation', projectId: '项目一' }, access: 'read' },
    {
      resource: {
        kind: 'acceptance-history',
        projectId: '项目一',
        key: 'login_query',
      },
      access: 'write',
    },
  ];
  acquireResources(env.database, {
    host: env.scope('运行一').host,
    resources: shared,
  });
  const result = acquireResources(env.database, {
    host: env.scope('运行二').host,
    resources: [{ ...acceptance, access: 'read' }],
  });
  assert.equal(result.status, 'conflict');
  assert.equal(
    acquireResources(env.database, {
      host: env.scope('运行三').host,
      resources: [installation],
    }).status,
    'acquired',
  );
  assert.equal(
    acquireResources(env.database, {
      host: env.scope('运行四').host,
      resources: [
        {
          resource: {
            kind: 'acceptance-history',
            projectId: '项目一',
            key: 'payment_query',
          },
          access: 'write',
        },
      ],
    }).status,
    'acquired',
  );
});

await test('多资源中一项冲突时不登记任何新占用，保留全部冲突信息', (t) => {
  const env = environment(t);
  const paths = ['a', 'b'].map((name) => join(env.directory, name));
  for (const [index, path] of paths.entries()) {
    acquireResources(env.database, {
      host: env.scope(`已有${index}`).host,
      resources: [env.workspace('write', '项目一', path)],
    });
  }
  const before = listResourceOccupancies(env.database);
  const result = acquireResources(env.database, {
    host: env.scope('新运行').host,
    resources: [
      env.workspace('write'),
      ...paths.map((path) => env.workspace('read', '项目一', path)),
    ],
  });
  assert.equal(result.status, 'conflict');
  if (result.status === 'conflict') assert.equal(result.conflicts.length, 2);
  assert.deepEqual(listResourceOccupancies(env.database), before);
});

await test('重复路径规范化并按最强访问登记，不依赖路径存在', (t) => {
  const env = environment(t);
  const result = acquireResources(env.database, {
    host: env.scope('运行一').host,
    resources: [
      env.workspace('read'),
      env.workspace(
        'write',
        '项目一',
        join(env.directory, 'unused', '..', 'tree'),
      ),
    ],
  });
  assert.equal(result.status, 'acquired');
  if (result.status === 'acquired') {
    assert.equal(result.occupancies.length, 2);
    assert.equal(result.occupancies[1]?.access, 'write');
  }
  assert.equal(
    acquireResources(env.database, {
      host: env.scope('运行二').host,
      resources: [env.workspace('read')],
    }).status,
    'conflict',
  );
});

await test('实际关闭后只释放自己的读占用，重复释放为零条', async (t) => {
  const env = environment(t);
  const first = env.scope('运行一');
  const second = env.scope('运行二');
  for (const scope of [first, second])
    acquireResources(env.database, {
      host: scope.host,
      resources: [env.workspace('read')],
    });
  const closure = await first.close();
  assert.deepEqual(
    releaseResources(env.database, { host: first.host, closure }),
    { status: 'released', count: 2 },
  );
  assert.deepEqual(
    releaseResources(env.database, { host: first.host, closure }),
    { status: 'released', count: 0 },
  );
  assert.ok(
    listResourceOccupancies(env.database).every(
      (row) => row.hostProcessId === second.host.id,
    ),
  );
  await assert.rejects(
    first.start({ file: process.execPath, cwd: env.directory }),
    /已关闭/,
  );
  assert.equal(
    acquireResources(env.database, {
      host: env.scope('运行三').host,
      resources: [env.workspace('write')],
    }).status,
    'conflict',
  );
});

await test('手工关闭对象、其他范围的证明和数据库结束标记均不能代替真实退出', async (t) => {
  const env = environment(t);
  const scope = env.scope('运行一');
  acquireResources(env.database, {
    host: scope.host,
    resources: [env.workspace('write')],
  });
  const before = listResourceOccupancies(env.database);
  const counterfeit: ProcessClosure = {
    closed: true,
    childrenExited: true,
    hostProcessId: scope.host.id,
    results: [],
  };
  assert.deepEqual(
    releaseResources(env.database, { host: scope.host, closure: counterfeit }),
    { status: 'retained', reason: 'exit-unconfirmed' },
  );
  const otherClosure = await env.scope('其他运行').close();
  assert.equal(
    releaseResources(env.database, { host: scope.host, closure: otherClosure })
      .status,
    'retained',
  );
  // 没有子进程记录仍需实际关闭；证明复制后不再具有原内存范围的来源。
  const closure = await scope.close();
  assert.equal(
    releaseResources(env.database, {
      host: scope.host,
      closure: { ...closure },
    }).status,
    'retained',
  );
  env.database.db.run(
    sql`UPDATE processes SET ended_at = '假结束' WHERE id = ${scope.host.id}`,
  );
  assert.deepEqual(
    releaseResources(env.database, { host: scope.host, closure }),
    { status: 'retained', reason: 'ownership-mismatch' },
  );
  assert.deepEqual(listResourceOccupancies(env.database), before);
});

await test('同 ID 后次执行的占用不受前次陈旧收尾影响', async (t) => {
  const env = environment(t);
  const first = env.scope('可复用运行');
  acquireResources(env.database, {
    host: first.host,
    resources: [env.workspace('write')],
  });
  const closure = await first.close();
  releaseResources(env.database, { host: first.host, closure });
  const next = env.scope('可复用运行');
  acquireResources(env.database, {
    host: next.host,
    resources: [env.workspace('write')],
  });
  const before = listResourceOccupancies(env.database);
  assert.deepEqual(
    releaseResources(env.database, { host: first.host, closure }),
    { status: 'retained', reason: 'ownership-mismatch' },
  );
  assert.deepEqual(listResourceOccupancies(env.database), before);
});

await test('宿主 ID、启动标记和命令修改会拒绝申请或释放', async (t) => {
  const env = environment(t);
  const scope = env.scope('运行一');
  for (const host of [
    { ...scope.host, id: scope.host.id + 10 },
    { ...scope.host, startMarker: '不同启动标记' },
    { ...scope.host, command: '不同命令' },
  ])
    assert.throws(
      () =>
        acquireResources(env.database, {
          host,
          resources: [env.workspace('write')],
        }),
      /归属不符/,
    );
  assert.equal(listResourceOccupancies(env.database).length, 0);
  acquireResources(env.database, {
    host: scope.host,
    resources: [env.workspace('write')],
  });
  const closure = await scope.close();
  env.database.db.run(
    sql`UPDATE processes SET command = '已修改' WHERE id = ${scope.host.id}`,
  );
  assert.equal(
    releaseResources(env.database, { host: scope.host, closure }).status,
    'retained',
  );
  assert.equal(listResourceOccupancies(env.database).length, 2);
});

await test('占用写入中途失败全部回滚，不留下 run 占用', (t) => {
  const env = environment(t);
  env.database.db.run(
    sql`CREATE TRIGGER reject_workspace BEFORE INSERT ON resource_occupancies WHEN NEW.resource_kind = 'workspace' BEGIN SELECT RAISE(ABORT, '占用写入失败'); END`,
  );
  const scope = env.scope('运行一');
  assert.throws(() =>
    acquireResources(env.database, {
      host: scope.host,
      resources: [env.workspace('write')],
    }),
  );
  assert.deepEqual(listResourceOccupancies(env.database), []);
  env.database.db.run(sql`DROP TRIGGER reject_workspace`);
  assert.equal(
    acquireResources(env.database, {
      host: scope.host,
      resources: [env.workspace('write')],
    }).status,
    'acquired',
  );
});

await test('释放失败整体回滚保留占用，修复后可重试', async (t) => {
  const env = environment(t);
  const scope = env.scope('运行一');
  acquireResources(env.database, {
    host: scope.host,
    resources: [env.workspace('write')],
  });
  const before = listResourceOccupancies(env.database);
  const closure = await scope.close();
  env.database.db.run(
    sql`CREATE TRIGGER reject_release BEFORE DELETE ON resource_occupancies WHEN OLD.resource_kind = 'workspace' BEGIN SELECT RAISE(ABORT, '释放失败'); END`,
  );
  assert.throws(() =>
    releaseResources(env.database, { host: scope.host, closure }),
  );
  assert.deepEqual(listResourceOccupancies(env.database), before);
  env.database.db.run(sql`DROP TRIGGER reject_release`);
  assert.deepEqual(
    releaseResources(env.database, { host: scope.host, closure }),
    { status: 'released', count: 2 },
  );
});

await test('登记与释放可共用调用者短事务，其他写入失败一并回滚', async (t) => {
  const env = environment(t);
  const scope = env.scope('运行一');
  assert.throws(
    () =>
      env.database.transaction((db) => {
        assert.equal(
          acquireResources(
            env.database,
            { host: scope.host, resources: [env.workspace('write')] },
            db,
          ).status,
          'acquired',
        );
        db.run(
          sql`INSERT INTO projects (project_id, main_workspace_path) VALUES ('项目一', '/workspace')`,
        );
        throw new Error('调用者失败');
      }),
    /调用者失败/,
  );
  assert.deepEqual(listResourceOccupancies(env.database), []);
  assert.deepEqual(env.database.db.all(sql`SELECT * FROM projects`), []);
  env.database.transaction((db) =>
    acquireResources(
      env.database,
      { host: scope.host, resources: [env.workspace('write')] },
      db,
    ),
  );
  const before = listResourceOccupancies(env.database);
  const closure = await scope.close();
  assert.throws(
    () =>
      env.database.transaction((db) => {
        assert.equal(
          releaseResources(env.database, { host: scope.host, closure }, db)
            .status,
          'released',
        );
        throw new Error('最终结果失败');
      }),
    /最终结果失败/,
  );
  assert.deepEqual(listResourceOccupancies(env.database), before);
  env.database.transaction((db) =>
    releaseResources(env.database, { host: scope.host, closure }, db),
  );
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('共用执行器必须来自当前全局库的活动事务', async (t) => {
  const env = environment(t);
  const scope = env.scope('运行一');
  const request = { host: scope.host, resources: [env.workspace('write')] };
  assert.throws(
    () => acquireResources(env.database, request, env.database.db),
    /活动短事务/,
  );
  const other = openDatabase({
    scope: 'global',
    path: join(env.directory, 'other.db'),
  });
  try {
    other.transaction((db) =>
      assert.throws(
        () => acquireResources(env.database, request, db),
        /活动短事务/,
      ),
    );
  } finally {
    other.close();
  }
  const closure = await scope.close();
  assert.throws(
    () =>
      releaseResources(
        env.database,
        { host: scope.host, closure },
        env.database.db,
      ),
    /活动短事务/,
  );
});

await test('项目库及未解析路径拒绝操作，不写入占用', (t) => {
  const env = environment(t);
  const host = env.scope('运行一').host;
  assert.throws(
    () =>
      acquireResources(env.database, {
        host,
        resources: [env.workspace('read', '项目一', 'relative/tree')],
      }),
    /绝对路径/,
  );
  assert.throws(
    () =>
      acquireResources(env.database, {
        host,
        resources: [env.workspace('read', '')],
      }),
    /projectId/,
  );
  const project = openDatabase({
    scope: 'project',
    path: join(env.directory, 'project.db'),
  });
  try {
    assert.throws(
      () => acquireResources(project, { host, resources: [] }),
      /全局数据库/,
    );
    assert.throws(() => listResourceOccupancies(project), /全局数据库/);
  } finally {
    project.close();
  }
  assert.deepEqual(listResourceOccupancies(env.database), []);
});
