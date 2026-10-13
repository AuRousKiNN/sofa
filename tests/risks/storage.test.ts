import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { sql } from 'drizzle-orm';
import { scenarios, root } from '../support/environment.js';
import {
  openDatabase,
  backupDatabase,
  migrateDatabase,
  SchemaCompatibilityError,
} from '../../src/modules/storage/index.js';

const scenario = scenarios();
scenario(
  '备份包含 WAL 中已提交的数据，可独立重新打开且拒绝覆盖既有备份',
  async (env) => {
    const path = join(env.state, 'project.db'),
      destination = join(env.state, 'backup.db');
    const db = openDatabase({ path, scope: 'project' });
    env.own(() => db.close());
    db.db.run(
      sql`INSERT INTO project_identity (singleton, project_id) VALUES (1, 'preserved-project')`,
    );
    assert.equal(await backupDatabase({ path, destination }), destination);
    const copy = openDatabase({
      path: destination,
      scope: 'project',
      create: false,
    });
    try {
      assert.equal(
        copy.db.get<{ project_id: string }>(
          sql`SELECT project_id FROM project_identity`,
        )?.project_id,
        'preserved-project',
      );
    } finally {
      copy.close();
    }
    await assert.rejects(backupDatabase({ path, destination }));
  },
);
scenario(
  '已发布初版迁移保留已有数据，普通打开拒绝升级，显式维护后支持新操作',
  async (env) => {
    const path = join(env.state, 'old.db');
    const migration = readMigrationFiles({
      migrationsFolder: join(root, 'src/modules/storage/migrations/global'),
    })[0];
    assert.ok(migration);
    assert.equal(migration.name, '20261010092241_global_initial');
    const old = new DatabaseSync(path);
    try {
      old.exec(
        `CREATE TABLE __drizzle_migrations (
  id INTEGER PRIMARY KEY,
  hash text NOT NULL,
  created_at numeric,
  name text,
  applied_at TEXT
)`,
      );
      for (const statement of migration.sql) old.exec(statement);
      old
        .prepare(
          'INSERT INTO __drizzle_migrations (id, hash, created_at, name) VALUES (1, ?, ?, ?)',
        )
        .run(migration.hash, migration.folderMillis, migration.name);
      old.exec(
        "INSERT INTO projects (project_id, main_workspace_path) VALUES ('old-project', '/old/project')",
      );
    } finally {
      old.close();
    }
    assert.throws(
      () => openDatabase({ path, scope: 'global' }),
      (error: unknown) =>
        error instanceof SchemaCompatibilityError &&
        error.reason === 'upgrade-required',
    );
    await backupDatabase({
      path,
      destination: join(env.state, 'old-backup.db'),
    });
    migrateDatabase({ path, scope: 'global' });
    const db = openDatabase({ path, scope: 'global', create: false });
    try {
      assert.equal(
        db.db.get<{ project_id: string }>(sql`SELECT project_id FROM projects`)
          ?.project_id,
        'old-project',
      );
      db.db.run(
        sql`INSERT INTO projects (project_id, main_workspace_path) VALUES ('new-project', '/new/project')`,
      );
      assert.equal(db.db.all(sql`SELECT * FROM projects`).length, 2);
    } finally {
      db.close();
    }
    migrateDatabase({ path, scope: 'global' });
  },
);
