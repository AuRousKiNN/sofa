import { sql } from 'drizzle-orm';
import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// 单库最多一个稳定身份；生成与复用规则由 projects 管理。
export const projectIdentity = sqliteTable(
  'project_identity',
  {
    singleton: integer('singleton').primaryKey().default(1),
    projectId: text('project_id').notNull().unique(),
    commonDirectory: text('common_directory'),
  },
  (table) => [check('project_identity_singleton', sql`${table.singleton} = 1`)],
);

// configuration 管理；项目只保存显式叶字段，不复制全局配置。
export const projectConfiguration = sqliteTable('configuration', {
  key: text('key').notNull().primaryKey(),
  value: text('value').notNull(),
});
