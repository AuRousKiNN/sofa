import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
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

// coordination 管理；运行与宿主归属由占用登记操作一并核对。
export const resourceOccupancies = sqliteTable(
  'resource_occupancies',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    resourceKind: text('resource_kind', {
      enum: [
        'run',
        'workspace',
        'installation',
        'document',
        'acceptance-history',
      ],
    }).notNull(),
    projectId: text('project_id').notNull(),
    resourceKey: text('resource_key').notNull(),
    access: text('access', { enum: ['read', 'write'] }).notNull(),
    runId: text('run_id').notNull(),
    hostProcessId: integer('host_process_id')
      .notNull()
      .references(() => processRecords.id),
    acquiredAt: text('acquired_at').notNull(),
  },
  (table) => [
    check('occupancy_access', sql`${table.access} IN ('read', 'write')`),
    check(
      'occupancy_kind',
      sql`${table.resourceKind} IN ('run', 'workspace', 'installation', 'document', 'acceptance-history')`,
    ),
    check(
      'occupancy_resource',
      sql`length(${table.resourceKey}) > 0 AND length(${table.runId}) > 0 AND ((${table.resourceKind} = 'run' AND ${table.projectId} = '' AND ${table.resourceKey} = ${table.runId} AND ${table.access} = 'write') OR (${table.resourceKind} <> 'run' AND length(${table.projectId}) > 0))`,
    ),
    index('occupancies_resource_idx').on(
      table.resourceKind,
      table.projectId,
      table.resourceKey,
    ),
    index('occupancies_run_id_idx').on(table.runId),
    uniqueIndex('occupancies_host_resource_idx').on(
      table.hostProcessId,
      table.resourceKind,
      table.projectId,
      table.resourceKey,
    ),
  ],
);
