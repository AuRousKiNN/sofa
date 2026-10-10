import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { sql } from 'drizzle-orm';
import { listResourceOccupancies } from '../coordination/index.js';
import {
  createProcessScope,
  getHostProcessRecord,
} from '../processes/index.js';
import type { ProcessClosure, ProcessScope } from '../processes/index.js';
import { openDatabase } from '../storage/index.js';
import { startRun, finishRun, getRun, listRunEvents } from './index.js';
import type { RunOutcome, StartRunOptions } from './index.js';

const success: RunOutcome = { status: 'success', reason: null };

function environment(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-runs-'));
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
  function scope(runId = '运行一') {
    const created = createProcessScope({
      database,
      runId,
      graceMs: 0,
      killWaitMs: 200,
    });
    scopes.push(created);
    return created;
  }
  function options(
    host: ProcessScope['host'],
    changes: Partial<StartRunOptions> = {},
  ): StartRunOptions {
    return {
      host,
      projectId: '项目一',
      workspacePath: join(directory, 'tree'),
      workflow: 'global:quality',
      mode: 'create',
      ...changes,
    };
  }
  function snapshot(runId = '运行一') {
    return {
      run: getRun(database, runId),
      events: listRunEvents(database, runId),
      occupancies: listResourceOccupancies(database),
    };
  }
  return { directory, database, scope, options, snapshot };
}

await test('启动及实际受管命令结束，原子保存结果与释放，宿主仍存活且能力已关闭', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  const started = startRun(env.database, env.options(scope.host));
  assert.equal(started.status, 'started');
  assert.equal(getRun(env.database, scope.host.runId)?.status, 'running');
  assert.equal(listResourceOccupancies(env.database).length, 2);
  assert.equal(env.database.inTransaction, false);
  const child = await scope.start({
    file: process.execPath,
    args: ['-e', "process.stdout.write('ready')"],
    cwd: env.directory,
    onStdout: () => assert.equal(env.database.inTransaction, false),
  });
  assert.equal((await child.wait()).status, 'exited');
  const closure = await scope.close();
  assert.equal(env.database.inTransaction, false);
  const result = finishRun(env.database, {
    host: scope.host,
    closure,
    outcome: success,
  });
  assert.equal(result.status, 'finished');
  if (result.status === 'finished') assert.equal(result.releasedCount, 2);
  const run = getRun(env.database, scope.host.runId);
  assert.equal(run?.status, 'success');
  assert.ok(run?.endedAt);
  assert.equal(
    getHostProcessRecord(env.database, scope.host.id)?.endedAt,
    null,
  );
  assert.deepEqual(listResourceOccupancies(env.database), []);
  assert.deepEqual(
    listRunEvents(env.database, scope.host.runId).map((event) => [
      event.kind,
      event.status,
    ]),
    [
      ['started', 'running'],
      ['finished', 'success'],
    ],
  );
  await assert.rejects(
    scope.start({ file: process.execPath, cwd: env.directory }),
    /已关闭/,
  );
});

await test('准入后准备失败保存原因，复用同一记录成功且保留旧失败事实', async (t) => {
  const env = environment(t);
  const first = env.scope();
  startRun(env.database, env.options(first.host));
  const closure = await first.close();
  const outcome: RunOutcome = {
    status: 'fail',
    reason: '创建工作树失败：Git 拒绝目标分支',
  };
  finishRun(env.database, { host: first.host, closure, outcome });
  const before = env.snapshot();
  const next = env.scope();
  assert.equal(
    startRun(
      env.database,
      env.options(next.host, { mode: 'reuse', workflow: 'global:prompt' }),
    ).status,
    'started',
  );
  const active = getRun(env.database, first.host.runId);
  assert.equal(active?.hostProcessId, next.host.id);
  assert.equal(active?.createdAt, before.run?.createdAt);
  assert.equal(active?.endedAt, null);
  assert.equal(active?.reason, null);
  assert.equal(active?.workflow, 'global:prompt');
  finishRun(env.database, {
    host: next.host,
    closure: await next.close(),
    outcome: success,
  });
  assert.equal(getRun(env.database, first.host.runId)?.status, 'success');
  const events = listRunEvents(env.database, first.host.runId);
  assert.deepEqual(events.slice(0, 2), before.events);
  assert.deepEqual(
    events.map((event) => event.status),
    ['running', 'fail', 'running', 'success'],
  );
  assert.equal(events[1]?.reason, outcome.reason);
});

await test('取消作为独立结果保存，保留原因并释放本次占用', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  startRun(env.database, env.options(scope.host));
  finishRun(env.database, {
    host: scope.host,
    closure: await scope.close(),
    outcome: { status: 'cancelled', reason: '当前终端请求取消' },
  });
  assert.equal(getRun(env.database, scope.host.runId)?.status, 'cancelled');
  assert.deepEqual(listResourceOccupancies(env.database), []);
});

await test('创建/复用拒绝与跨项目、跨工作树绑定拒绝均不改变旧结果', async (t) => {
  const env = environment(t);
  const first = env.scope();
  startRun(env.database, env.options(first.host));
  finishRun(env.database, {
    host: first.host,
    closure: await first.close(),
    outcome: { status: 'fail', reason: '已有失败' },
  });
  const before = env.snapshot();
  const next = env.scope();
  for (const [changes, reason] of [
    [{}, 'id-exists'],
    [{ mode: 'reuse', projectId: '其他项目' }, 'binding-mismatch'],
    [
      { mode: 'reuse', workspacePath: join(env.directory, 'other') },
      'binding-mismatch',
    ],
  ] satisfies [Partial<StartRunOptions>, string][]) {
    assert.deepEqual(startRun(env.database, env.options(next.host, changes)), {
      status: 'rejected',
      reason,
    });
    assert.deepEqual(env.snapshot(), before);
  }
  const missing = env.scope('不存在');
  assert.deepEqual(
    startRun(env.database, env.options(missing.host, { mode: 'reuse' })),
    { status: 'rejected', reason: 'not-found' },
  );
  assert.equal(getRun(env.database, missing.host.runId), undefined);
});

await test('同 ID 活动执行不能复用；即使占用被外部移除也不接管未结束记录', (t) => {
  const env = environment(t);
  const first = env.scope();
  startRun(env.database, env.options(first.host));
  const next = env.scope();
  const before = env.snapshot();
  assert.deepEqual(
    startRun(env.database, env.options(next.host, { mode: 'reuse' })),
    { status: 'rejected', reason: 'unfinished' },
  );
  assert.deepEqual(env.snapshot(), before);
  env.database.db.run(sql`DELETE FROM resource_occupancies`);
  assert.deepEqual(
    startRun(env.database, env.options(next.host, { mode: 'reuse' })),
    { status: 'rejected', reason: 'unfinished' },
  );
  assert.deepEqual(
    listRunEvents(env.database, first.host.runId),
    before.events,
  );
});

await test('工作树路径规范化且允许创建前准入，每次复用要求新的进程范围', async (t) => {
  const env = environment(t);
  const first = env.scope();
  const path = join(env.directory, 'missing', '..', 'tree');
  startRun(env.database, env.options(first.host, { workspacePath: path }));
  assert.equal(existsSync(join(env.directory, 'tree')), false);
  const closure = await first.close();
  finishRun(env.database, { host: first.host, closure, outcome: success });
  const before = env.snapshot();
  assert.deepEqual(
    startRun(env.database, env.options(first.host, { mode: 'reuse' })),
    { status: 'rejected', reason: 'host-already-used' },
  );
  assert.deepEqual(env.snapshot(), before);
  const next = env.scope();
  assert.equal(
    startRun(env.database, env.options(next.host, { mode: 'reuse' })).status,
    'started',
  );
});

await test('多个资源发生冲突时不创建新运行或任何部分占用', (t) => {
  const env = environment(t);
  const first = env.scope();
  startRun(
    env.database,
    env.options(first.host, {
      resources: [
        {
          resource: { kind: 'installation', projectId: '项目一' },
          access: 'write',
        },
      ],
    }),
  );
  const before = env.snapshot();
  const next = env.scope('新运行');
  const result = startRun(
    env.database,
    env.options(next.host, {
      resources: [
        {
          resource: { kind: 'installation', projectId: '项目一' },
          access: 'read',
        },
      ],
    }),
  );
  assert.equal(result.status, 'conflict');
  if (result.status === 'conflict') assert.equal(result.conflicts.length, 2);
  assert.deepEqual(env.snapshot(), before);
  assert.equal(getRun(env.database, next.host.runId), undefined);
  assert.deepEqual(listRunEvents(env.database, next.host.runId), []);
});

for (const [name, trigger] of [
  [
    '占用写入',
    "CREATE TRIGGER reject_start BEFORE INSERT ON resource_occupancies WHEN NEW.resource_kind = 'workspace' BEGIN SELECT RAISE(ABORT, '占用失败'); END",
  ],
  [
    '运行记录保存',
    "CREATE TRIGGER reject_start BEFORE INSERT ON runs BEGIN SELECT RAISE(ABORT, '运行保存失败'); END",
  ],
  [
    '启动事件保存',
    "CREATE TRIGGER reject_start BEFORE INSERT ON run_events BEGIN SELECT RAISE(ABORT, '事件保存失败'); END",
  ],
] as const) {
  await test(`${name}失败，启动记录、事件和全部占用回滚，修复后可重试`, (t) => {
    const env = environment(t);
    const scope = env.scope();
    env.database.db.run(sql.raw(trigger));
    assert.throws(() => startRun(env.database, env.options(scope.host)));
    assert.deepEqual(env.snapshot(), {
      run: undefined,
      events: [],
      occupancies: [],
    });
    env.database.db.run(sql`DROP TRIGGER reject_start`);
    assert.equal(
      startRun(env.database, env.options(scope.host)).status,
      'started',
    );
  });
}

await test('复用运行记录保存失败，旧结果及旧历史回滚且没有新占用', async (t) => {
  const env = environment(t);
  const first = env.scope();
  startRun(env.database, env.options(first.host));
  finishRun(env.database, {
    host: first.host,
    closure: await first.close(),
    outcome: success,
  });
  const before = env.snapshot();
  const next = env.scope();
  env.database.db.run(
    sql`CREATE TRIGGER reject_reuse BEFORE UPDATE ON runs BEGIN SELECT RAISE(ABORT, '复用保存失败'); END`,
  );
  assert.throws(() =>
    startRun(env.database, env.options(next.host, { mode: 'reuse' })),
  );
  assert.deepEqual(env.snapshot(), before);
});

for (const [name, trigger] of [
  [
    '最终结果保存',
    "CREATE TRIGGER reject_finish BEFORE UPDATE ON runs BEGIN SELECT RAISE(ABORT, '结果保存失败'); END",
  ],
  [
    '结束事件保存',
    "CREATE TRIGGER reject_finish BEFORE INSERT ON run_events WHEN NEW.kind = 'finished' BEGIN SELECT RAISE(ABORT, '事件保存失败'); END",
  ],
  [
    '占用释放',
    "CREATE TRIGGER reject_finish BEFORE DELETE ON resource_occupancies WHEN OLD.resource_kind = 'workspace' BEGIN SELECT RAISE(ABORT, '释放失败'); END",
  ],
] as const) {
  await test(`${name}失败，结束事务整体回滚并保留占用，原始关闭证明可重试`, async (t) => {
    const env = environment(t);
    const scope = env.scope();
    startRun(env.database, env.options(scope.host));
    const before = env.snapshot();
    const options = {
      host: scope.host,
      closure: await scope.close(),
      outcome: { status: 'fail', reason: '原始准备失败' },
    } satisfies Parameters<typeof finishRun>[1];
    env.database.db.run(sql.raw(trigger));
    assert.throws(() => finishRun(env.database, options));
    assert.deepEqual(env.snapshot(), before);
    env.database.db.run(sql`DROP TRIGGER reject_finish`);
    assert.equal(finishRun(env.database, options).status, 'finished');
    assert.equal(
      getRun(env.database, scope.host.runId)?.reason,
      '原始准备失败',
    );
    assert.deepEqual(listResourceOccupancies(env.database), []);
  });
}

for (const operation of ['start', 'finish'] as const) {
  await test(`${operation} COMMIT 失败也整体回滚，保留先前事实`, async (t) => {
    const env = environment(t);
    const scope = env.scope();
    if (operation === 'finish') startRun(env.database, env.options(scope.host));
    const before = env.snapshot();
    const closure = operation === 'finish' ? await scope.close() : undefined;
    env.database.db.run(
      sql`CREATE TABLE commit_probe (project_id TEXT REFERENCES projects(project_id) DEFERRABLE INITIALLY DEFERRED)`,
    );
    env.database.db.run(
      sql.raw(
        `CREATE TRIGGER reject_commit AFTER ${operation === 'start' ? 'INSERT' : 'UPDATE'} ON runs BEGIN INSERT INTO commit_probe VALUES ('不存在的项目'); END`,
      ),
    );
    if (operation === 'start')
      assert.throws(() => startRun(env.database, env.options(scope.host)));
    else {
      assert.ok(closure);
      assert.throws(() =>
        finishRun(env.database, {
          host: scope.host,
          closure,
          outcome: success,
        }),
      );
    }
    assert.deepEqual(env.snapshot(), before);
    assert.deepEqual(env.database.db.all(sql`SELECT * FROM commit_probe`), []);
    env.database.db.run(sql`DROP TRIGGER reject_commit`);
    assert.equal(env.database.inTransaction, false);
    if (closure)
      assert.equal(
        finishRun(env.database, { host: scope.host, closure, outcome: success })
          .status,
        'finished',
      );
    else
      assert.equal(
        startRun(env.database, env.options(scope.host)).status,
        'started',
      );
  });
}

await test('手工、复制或其他范围的关闭证明不能保存结束结果或释放占用', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  startRun(env.database, env.options(scope.host));
  const before = env.snapshot();
  const counterfeit: ProcessClosure = {
    closed: true,
    childrenExited: true,
    hostProcessId: scope.host.id,
    results: [],
  };
  const other = await env.scope('其他范围').close();
  for (const closure of [counterfeit, other]) {
    assert.deepEqual(
      finishRun(env.database, { host: scope.host, closure, outcome: success }),
      { status: 'retained', reason: 'exit-unconfirmed' },
    );
    assert.deepEqual(env.snapshot(), before);
  }
  const closure = await scope.close();
  assert.deepEqual(
    finishRun(env.database, {
      host: scope.host,
      closure: { ...closure },
      outcome: success,
    }),
    { status: 'retained', reason: 'exit-unconfirmed' },
  );
  assert.deepEqual(env.snapshot(), before);
});

await test('真实关闭后宿主身份被修改，结束结果和事件写入也必须回滚', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  startRun(env.database, env.options(scope.host));
  const before = env.snapshot();
  const closure = await scope.close();
  env.database.db.run(
    sql`UPDATE processes SET command = '已改变的身份' WHERE id = ${scope.host.id}`,
  );
  assert.deepEqual(
    finishRun(env.database, { host: scope.host, closure, outcome: success }),
    { status: 'retained', reason: 'ownership-mismatch' },
  );
  assert.deepEqual(env.snapshot(), before);
});

await test('同 ID 重复结束不重写结果；旧回调不能影响后次活动或结束记录', async (t) => {
  const env = environment(t);
  const first = env.scope();
  startRun(env.database, env.options(first.host));
  const closure = await first.close();
  finishRun(env.database, { host: first.host, closure, outcome: success });
  const before = env.snapshot();
  assert.equal(
    finishRun(env.database, {
      host: first.host,
      closure,
      outcome: { status: 'fail', reason: '迟到失败' },
    }).status,
    'already-finished',
  );
  assert.deepEqual(env.snapshot(), before);
  const next = env.scope();
  startRun(env.database, env.options(next.host, { mode: 'reuse' }));
  const active = env.snapshot();
  assert.deepEqual(
    finishRun(env.database, { host: first.host, closure, outcome: success }),
    { status: 'retained', reason: 'ownership-mismatch' },
  );
  assert.deepEqual(env.snapshot(), active);
  finishRun(env.database, {
    host: next.host,
    closure: await next.close(),
    outcome: { status: 'fail', reason: '后次失败' },
  });
  const ended = env.snapshot();
  assert.equal(
    finishRun(env.database, { host: first.host, closure, outcome: success })
      .status,
    'retained',
  );
  assert.deepEqual(env.snapshot(), ended);
});

await test('两个只读运行共享工作树，结束事务只释放本次占用', async (t) => {
  const env = environment(t);
  const first = env.scope();
  const second = env.scope('只读二');
  for (const scope of [first, second])
    assert.equal(
      startRun(
        env.database,
        env.options(scope.host, { workspaceAccess: 'read' }),
      ).status,
      'started',
    );
  finishRun(env.database, {
    host: first.host,
    closure: await first.close(),
    outcome: success,
  });
  assert.equal(listResourceOccupancies(env.database).length, 2);
  assert.ok(
    listResourceOccupancies(env.database).every(
      (row) => row.hostProcessId === second.host.id,
    ),
  );
  assert.equal(getRun(env.database, second.host.runId)?.status, 'running');
});

await test('无效输入与项目库拒绝不产生运行事实', async (t) => {
  const env = environment(t);
  const scope = env.scope();
  for (const changes of [
    { workspacePath: 'relative' },
    { projectId: '' },
    { workflow: '' },
  ]) {
    assert.throws(() =>
      startRun(env.database, env.options(scope.host, changes)),
    );
  }
  const closure = await scope.close();
  const project = openDatabase({
    scope: 'project',
    path: join(env.directory, 'project.db'),
  });
  try {
    assert.throws(
      () => startRun(project, env.options(scope.host)),
      /全局数据库/,
    );
    assert.throws(() => getRun(project, scope.host.runId), /全局数据库/);
    assert.throws(() => listRunEvents(project, scope.host.runId), /全局数据库/);
    assert.throws(
      () => finishRun(project, { host: scope.host, closure, outcome: success }),
      /全局数据库/,
    );
  } finally {
    project.close();
  }
  assert.deepEqual(env.snapshot(), {
    run: undefined,
    events: [],
    occupancies: [],
  });
});
