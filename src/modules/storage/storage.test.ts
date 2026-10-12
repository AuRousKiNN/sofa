import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDatabase, projects } from './index.js';

await test('另一个连接持有写锁时有界拒绝事务；锁释放后连接仍可提交', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-storage-lock-'));
  const path = join(directory, 'global.db');
  const database = openDatabase({ scope: 'global', path, busyTimeoutMs: 40 });
  const competitor = new DatabaseSync(path);
  t.after(() => {
    competitor.close();
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });

  competitor.exec('BEGIN IMMEDIATE');
  let entered = false;
  const started = performance.now();
  assert.throws(
    () =>
      database.transaction(() => {
        entered = true;
      }),
    /locked/,
  );
  assert.equal(entered, false);
  assert.ok(performance.now() - started < 5000, '写锁等待必须有界');

  competitor.exec('ROLLBACK');
  database.transaction((executor) => {
    executor
      .insert(projects)
      .values({
        projectId: '锁释放后的项目',
        mainWorkspacePath: '/工作区',
      })
      .run();
  });
  assert.equal(
    database.db.select().from(projects).get()?.projectId,
    '锁释放后的项目',
  );
});
