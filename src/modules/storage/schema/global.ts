import {
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

// 登记与重关联由 projects 的 repository 管理。
export const projects = sqliteTable('projects', {
  projectId: text('project_id').notNull().primaryKey(),
  mainWorkspacePath: text('main_workspace_path').notNull().unique(),
});

// processes 的 repository 管理；run_id 的运行事实在 1.4 接入。
export const processRecords = sqliteTable(
  'processes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id').notNull(),
    hostProcessId: integer('host_process_id'),
    kind: text('kind').notNull(),
    pid: integer('pid').notNull(),
    startMarker: text('start_marker'),
    command: text('command').notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    exitCode: integer('exit_code'),
    signal: text('signal'),
  },
  (table) => [
    foreignKey({ columns: [table.hostProcessId], foreignColumns: [table.id] }),
    index('processes_run_id_idx').on(table.runId),
    index('processes_host_process_id_idx').on(table.hostProcessId),
  ],
);
