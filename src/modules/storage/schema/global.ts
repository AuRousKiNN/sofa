import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

// 登记与重关联由 projects 的 repository 管理。
export const projects = sqliteTable('projects', {
  projectId: text('project_id').notNull().primaryKey(),
  mainWorkspacePath: text('main_workspace_path').notNull().unique(),
});
