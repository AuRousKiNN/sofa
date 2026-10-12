import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { listResourceOccupancies } from '../coordination/index.js';
import { createProcessScope } from '../processes/index.js';
import type { ProcessScope } from '../processes/index.js';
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

// 旧宿主的结束回调与同 ID 后次执行相遇，CLI 无法稳定调用已退出宿主的内存回调。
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
