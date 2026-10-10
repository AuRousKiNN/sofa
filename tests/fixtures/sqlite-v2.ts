import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const records = sqliteTable('probe_records', {
  id: integer().primaryKey(),
  value: text().notNull(),
  note: text().notNull().default('迁移默认值'),
});
