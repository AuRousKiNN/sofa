import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scenarios } from '../support/environment.js';
import { openDatabase } from '../../src/modules/storage/index.js';
import {
  executeRun,
  getRunDetails,
  finishRun,
} from '../../src/modules/runs/index.js';
import { createWorkspaces } from '../../src/modules/workspaces/index.js';
import { createProjects } from '../../src/modules/projects/index.js';
import { createChecks } from '../../src/modules/checks/index.js';
import { validateQualityConfiguration } from '../../src/modules/configuration/index.js';
import { createProcessScope } from '../../src/modules/processes/index.js';
import {
  acquireResources,
  releaseResources,
} from '../../src/modules/coordination/index.js';

const scenario = scenarios(async (env) => {
  await env.initialize();
});
scenario(
  '真实 SQLite 写锁导致最终保存失败时仍解锁，历史 running 与收尾错误分别保留',
  async (env) => {
    const path = join(env.home, '.sofa/sofa.db');
    const db = openDatabase({ path, scope: 'global', busyTimeoutMs: 5 });
    env.own(() => db.close());
    const writer = new DatabaseSync(path);
    env.own(() => writer.close());
    let locked = false;
    try {
      const result = await executeRun(
        {
          startupDirectory: env.repo,
          workflow: 'global:quality',
          args: ['检查', '--run-id', 'save-failure'],
          onProgress(progress) {
            if (
              progress.kind === 'phase' &&
              progress.phase.info.name === 'quality' &&
              progress.phase.status === 'success'
            ) {
              writer.exec('BEGIN IMMEDIATE');
              locked = true;
            }
          },
        },
        {
          database: db,
          dataRoot: join(env.home, '.sofa/projects'),
          globalWorkflowsDirectory: join(env.home, '.sofa/workflow'),
          createServices(scope) {
            const workspaces = createWorkspaces({ processes: scope });
            return {
              workspaces,
              projects: createProjects({
                globalDatabase: db,
                workspaces,
                host: scope.host,
              }),
              checks: createChecks({
                database: db,
                processes: scope,
                validateConfiguration: validateQualityConfiguration,
              }),
            };
          },
        },
      );
      assert.equal(locked, true);
      assert.equal(result.status, 'executed');
      if (result.status === 'executed') {
        assert.equal(result.finish, null);
        assert.ok(result.cleanupErrors.length > 0);
      }
      writer.exec('ROLLBACK');
      locked = false;
      assert.equal(getRunDetails(db, 'save-failure')?.run.status, 'running');
      const next = createProcessScope({ database: db, runId: 'next-host' });
      try {
        const claim = acquireResources(db, {
          host: next.host,
          resources: [
            {
              resource: {
                kind: 'workspace',
                projectId:
                  getRunDetails(db, 'save-failure')?.run.projectId ?? '',
                path: env.repo,
              },
              access: 'write',
            },
          ],
        });
        assert.equal(claim.status, 'acquired');
      } finally {
        await next.close();
        releaseResources(db, { host: next.host });
      }
    } finally {
      if (locked) writer.exec('ROLLBACK');
    }
  },
);

scenario('同 ID 顺序复用后，陈旧宿主不能覆盖新执行的结束事实', async (env) => {
  await env.cli(['run', 'global:quality', '第一次', '--run-id', 'reused']);
  const db = openDatabase({
    path: join(env.home, '.sofa/sofa.db'),
    scope: 'global',
  });
  try {
    const first = getRunDetails(db, 'reused');
    assert.ok(first);
    const old = first.processes.find(
      (record) => record.id === first.run.hostProcessId,
    );
    assert.ok(old);
    await env.cli(['run', 'global:quality', '第二次', '--run-id', 'reused']);
    const current = getRunDetails(db, 'reused');
    assert.ok(current);
    assert.notEqual(current.run.hostProcessId, old.id);
    assert.deepEqual(
      finishRun(db, {
        host: old,
        outcome: { status: 'fail', reason: '陈旧结果' },
      }),
      { status: 'retained', reason: 'ownership-mismatch' },
    );
    assert.deepEqual(getRunDetails(db, 'reused')?.run, current.run);
  } finally {
    db.close();
  }
});
