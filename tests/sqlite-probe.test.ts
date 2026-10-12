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

await test('Drizzle Kit 生成的升级失败可回滚，修复后保留旧数据并继续类型化读写', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-sqlite-probe-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const migrations = join(directory, 'migrations');
  const initial = join(directory, 'initial');
  generate('sqlite-v1.ts', migrations, 'initial');
  cpSync(migrations, initial, { recursive: true });
  generate('sqlite-v2.ts', migrations, 'upgrade');
  const upgradeName = readdirSync(migrations).sort().at(-1);
  assert.ok(upgradeName);
  const upgradePath = join(migrations, upgradeName, 'migration.sql');
  const upgradeSql = readFileSync(upgradePath, 'utf8');
  const client = new DatabaseSync(join(directory, 'upgrade.sqlite'));
  try {
    const db = drizzle({ client });
    migrate(db, { migrationsFolder: initial });
    db.insert(oldRecords).values({ id: 1, value: '旧数据' }).run();
    writeFileSync(
      upgradePath,
      `${upgradeSql}
--> statement-breakpoint
UPDATE probe_records SET value = '应回滚';
--> statement-breakpoint
INSERT INTO missing_table VALUES (1);`,
    );
    assert.throws(
      () => migrate(db, { migrationsFolder: migrations }),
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

    writeFileSync(upgradePath, upgradeSql);
    migrate(db, { migrationsFolder: migrations });
    db.insert(records).values({ id: 2, value: '升级后数据' }).run();
    assert.deepEqual(db.select().from(records).orderBy(records.id).all(), [
      { id: 1, value: '旧数据', note: '迁移默认值' },
      { id: 2, value: '升级后数据', note: '迁移默认值' },
    ]);
    assert.equal(
      client.prepare('SELECT * FROM __drizzle_migrations').all().length,
      2,
    );
  } finally {
    client.close();
  }
});
