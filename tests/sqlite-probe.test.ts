import assert from 'node:assert/strict';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrate } from 'drizzle-orm/node-sqlite/migrator';
import { records as oldRecords } from './fixtures/sqlite-v1.js';
import { records } from './fixtures/sqlite-v2.js';
import { repositoryPath, successfulNode } from './probe-support.js';

function generate(schema: string, out: string, name: string): void {
  successfulNode(
    [
      join(repositoryPath, 'node_modules/drizzle-kit/bin.cjs'),
      'generate',
      '--dialect=sqlite',
      `--schema=${join(repositoryPath, 'tests/fixtures', schema)}`,
      `--out=${out}`,
      `--name=${name}`,
    ],
    repositoryPath,
  );
}

await test('Drizzle Kit 生成的迁移在真实 node:sqlite 数据库上执行', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-sqlite-probe-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const migrations = join(directory, 'migrations');
  const initial = join(directory, 'initial');
  generate('sqlite-v1.ts', migrations, 'initial');
  cpSync(migrations, initial, { recursive: true });
  generate('sqlite-v2.ts', migrations, 'upgrade');
  const migrationNames = readdirSync(migrations).sort();
  assert.equal(migrationNames.length, 2);
  const upgradeName = migrationNames[1];
  assert.ok(upgradeName);
  const upgradePath = join(migrations, upgradeName, 'migration.sql');
  const upgradeSql = readFileSync(upgradePath, 'utf8');
  assert.match(upgradeSql, /ALTER TABLE/);

  for (const scope of ['global', 'project']) {
    await t.test(`${scope} 空库建表、类型化读写及重复迁移`, () => {
      const client = new DatabaseSync(join(directory, `${scope}-new.sqlite`));
      try {
        const db = drizzle({ client });
        migrate(db, { migrationsFolder: migrations });
        db.insert(records).values({ id: 1, value: '新数据' }).run();
        assert.deepEqual(db.select().from(records).all(), [
          { id: 1, value: '新数据', note: '迁移默认值' },
        ]);
        migrate(db, { migrationsFolder: migrations });
        assert.equal(db.select().from(records).all().length, 1);
        assert.equal(
          client.prepare('SELECT * FROM __drizzle_migrations').all().length,
          2,
        );
      } finally {
        client.close();
      }
    });

    await t.test(`${scope} 关闭旧库后升级，保留旧数据并填充新字段`, () => {
      const path = join(directory, `${scope}-old.sqlite`);
      const oldClient = new DatabaseSync(path);
      try {
        const oldDb = drizzle({ client: oldClient });
        migrate(oldDb, { migrationsFolder: initial });
        oldDb.insert(oldRecords).values({ id: 1, value: '旧数据' }).run();
      } finally {
        oldClient.close();
      }
      const client = new DatabaseSync(path);
      try {
        const db = drizzle({ client });
        migrate(db, { migrationsFolder: migrations });
        assert.deepEqual(db.select().from(records).all(), [
          { id: 1, value: '旧数据', note: '迁移默认值' },
        ]);
      } finally {
        client.close();
      }
    });

    await t.test(
      `${scope} 迁移中途失败回滚 schema、数据和迁移记录，修复后可重试`,
      () => {
        const broken = join(directory, `${scope}-broken`);
        cpSync(migrations, broken, { recursive: true });
        const brokenPath = join(broken, upgradeName, 'migration.sql');
        writeFileSync(
          brokenPath,
          `${upgradeSql}
--> statement-breakpoint
UPDATE probe_records SET value = '应回滚';
--> statement-breakpoint
INSERT INTO missing_table VALUES (1);`,
        );
        const client = new DatabaseSync(
          join(directory, `${scope}-failure.sqlite`),
        );
        try {
          const db = drizzle({ client });
          migrate(db, { migrationsFolder: initial });
          db.insert(oldRecords).values({ id: 1, value: '旧数据' }).run();
          assert.throws(
            () => migrate(db, { migrationsFolder: broken }),
            /missing_table/,
          );
          assert.deepEqual(db.select().from(oldRecords).all(), [
            { id: 1, value: '旧数据' },
          ]);
          assert.throws(
            () => client.prepare('SELECT note FROM probe_records'),
            /no such column/,
          );
          assert.equal(
            client.prepare('SELECT * FROM __drizzle_migrations').all().length,
            1,
          );
          // 同一连接已脱离失败事务，可继续操作；失败迁移没有伪造成功记录。
          db.insert(oldRecords).values({ id: 2, value: '失败后写入' }).run();
          writeFileSync(brokenPath, upgradeSql);
          migrate(db, { migrationsFolder: broken });
          assert.deepEqual(
            db.select().from(records).orderBy(records.id).all(),
            [
              { id: 1, value: '旧数据', note: '迁移默认值' },
              { id: 2, value: '失败后写入', note: '迁移默认值' },
            ],
          );
          assert.equal(
            client.prepare('SELECT * FROM __drizzle_migrations').all().length,
            2,
          );
        } finally {
          client.close();
        }
      },
    );
  }
});
