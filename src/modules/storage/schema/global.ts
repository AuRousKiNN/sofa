import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

// 登记与重关联由 projects 的 repository 管理。
export const projects = sqliteTable('projects', {
  projectId: text('project_id').notNull().primaryKey(),
  mainWorkspacePath: text('main_workspace_path').notNull().unique(),
  commonDirectory: text('common_directory').unique(),
});

// processes 的 repository 管理；宿主登记先于 runs 准入，不要求已有运行。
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

// runs 的 repository 管理；同 ID 只保留一份项目/工作树绑定及当前总体结果。
export const runs = sqliteTable(
  'runs',
  {
    runId: text('run_id').notNull().primaryKey(),
    projectId: text('project_id').notNull(),
    workspacePath: text('workspace_path').notNull(),
    hostProcessId: integer('host_process_id')
      .notNull()
      .references(() => processRecords.id),
    workflow: text('workflow').notNull(),
    status: text('status', {
      enum: ['running', 'success', 'fail', 'cancelled'],
    }).notNull(),
    createdAt: text('created_at').notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    reason: text('reason'),
  },
  (table) => [
    check(
      'run_identity',
      sql`length(${table.runId}) > 0 AND length(${table.projectId}) > 0 AND length(${table.workspacePath}) > 0 AND length(${table.workflow}) > 0`,
    ),
    check(
      'run_state',
      sql`(${table.status} = 'running' AND ${table.endedAt} IS NULL AND ${table.reason} IS NULL) OR (${table.status} = 'success' AND ${table.endedAt} IS NOT NULL AND ${table.reason} IS NULL) OR (${table.status} IN ('fail', 'cancelled') AND ${table.endedAt} IS NOT NULL AND ${table.reason} IS NOT NULL AND length(${table.reason}) > 0)`,
    ),
    index('runs_project_workspace_idx').on(
      table.projectId,
      table.workspacePath,
    ),
  ],
);

// 启动、结束事实按实际宿主追加；不是另一层运行或执行实体。
export const runEvents = sqliteTable(
  'run_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id')
      .notNull()
      .references(() => runs.runId),
    hostProcessId: integer('host_process_id')
      .notNull()
      .references(() => processRecords.id),
    kind: text('kind', { enum: ['started', 'finished'] }).notNull(),
    workflow: text('workflow').notNull(),
    status: text('status', {
      enum: ['running', 'success', 'fail', 'cancelled'],
    }).notNull(),
    reason: text('reason'),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [
    check(
      'run_event_state',
      sql`(${table.kind} = 'started' AND ${table.status} = 'running' AND ${table.reason} IS NULL) OR (${table.kind} = 'finished' AND ((${table.status} = 'success' AND ${table.reason} IS NULL) OR (${table.status} IN ('fail', 'cancelled') AND ${table.reason} IS NOT NULL AND length(${table.reason}) > 0)))`,
    ),
    index('run_events_run_id_idx').on(table.runId, table.id),
    uniqueIndex('run_events_host_kind_idx').on(table.hostProcessId, table.kind),
  ],
);

// configuration 管理显式叶字段；首次初始值与初始化标记同事务提交。
export const globalConfiguration = sqliteTable('configuration', {
  key: text('key').notNull().primaryKey(),
  value: text('value').notNull(),
});
export const configurationInitialization = sqliteTable(
  'configuration_initialization',
  { singleton: integer('singleton').primaryKey() },
  (table) => [
    check(
      'configuration_initialization_singleton',
      sql`${table.singleton} = 1`,
    ),
  ],
);

// 本次上下文和历史事实均按真实宿主归属，不增加另一层运行实体。
export const runContexts = sqliteTable('run_contexts', {
  hostProcessId: integer('host_process_id')
    .primaryKey()
    .references(() => processRecords.id),
  runId: text('run_id')
    .notNull()
    .references(() => runs.runId),
  snapshot: text('snapshot').notNull(),
  recordedAt: text('recorded_at').notNull(),
});
export const runPhases = sqliteTable(
  'run_phases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id')
      .notNull()
      .references(() => runs.runId),
    hostProcessId: integer('host_process_id')
      .notNull()
      .references(() => processRecords.id),
    sequence: integer('sequence').notNull(),
    info: text('info').notNull(),
    status: text('status', {
      enum: ['running', 'success', 'fail', 'cancelled'],
    }).notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    result: text('result'),
    error: text('error'),
  },
  (table) => [
    uniqueIndex('run_phases_sequence_idx').on(table.runId, table.sequence),
    index('run_phases_host_idx').on(table.hostProcessId),
    check(
      'run_phase_state',
      sql`(${table.status} = 'running' AND ${table.endedAt} IS NULL AND ${table.result} IS NULL AND ${table.error} IS NULL) OR (${table.status} = 'success' AND ${table.endedAt} IS NOT NULL AND ${table.result} IS NOT NULL AND ${table.error} IS NULL) OR (${table.status} IN ('fail', 'cancelled') AND ${table.endedAt} IS NOT NULL AND ${table.result} IS NULL AND ${table.error} IS NOT NULL)`,
    ),
    check('run_phase_sequence', sql`${table.sequence} > 0`),
  ],
);
export const runLogs = sqliteTable('run_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id')
    .notNull()
    .references(() => runs.runId),
  hostProcessId: integer('host_process_id')
    .notNull()
    .references(() => processRecords.id),
  phaseId: integer('phase_id').references(() => runPhases.id),
  payload: text('payload').notNull(),
  path: text('path').notNull(),
  recordedAt: text('recorded_at').notNull(),
});
export const runWorkspaceCommands = sqliteTable('run_workspace_commands', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id')
    .notNull()
    .references(() => runs.runId),
  hostProcessId: integer('host_process_id')
    .notNull()
    .references(() => processRecords.id),
  details: text('details').notNull(),
  stdoutPath: text('stdout_path').notNull(),
  stderrPath: text('stderr_path').notNull(),
  recordedAt: text('recorded_at').notNull(),
});
export const runDiagnostics = sqliteTable(
  'run_diagnostics',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id')
      .notNull()
      .references(() => runs.runId),
    hostProcessId: integer('host_process_id')
      .notNull()
      .references(() => processRecords.id),
    phaseId: integer('phase_id').references(() => runPhases.id),
    kind: text('kind', { enum: ['failure', 'cleanup'] }).notNull(),
    location: text('location').notNull(),
    error: text('error').notNull(),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [
    check('run_diagnostic_kind', sql`${table.kind} IN ('failure', 'cleanup')`),
  ],
);

// checks 管理命令与证据；运行/阶段关联由 runs 另存。
export const qualityChecks = sqliteTable(
  'quality_checks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id').notNull(),
    hostProcessId: integer('host_process_id')
      .notNull()
      .references(() => processRecords.id),
    name: text('name').notNull(),
    area: text('area', { enum: ['frontend', 'backend'] }).notNull(),
    operation: text('operation', {
      enum: ['lint', 'typecheck', 'build'],
    }).notNull(),
    argv: text('argv').notNull(),
    cwd: text('cwd').notNull(),
    timeoutSeconds: integer('timeout_seconds').notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    durationSeconds: real('duration_seconds'),
    status: text('status', {
      enum: [
        'running',
        'passed',
        'failed',
        'not-started',
        'timed-out',
        'cancelled',
        'unknown',
        'evidence-failed',
      ],
    }).notNull(),
    processRecordId: integer('process_record_id').references(
      () => processRecords.id,
    ),
    exitCode: integer('exit_code'),
    signal: text('signal'),
    stdoutPath: text('stdout_path').notNull(),
    stderrPath: text('stderr_path').notNull(),
    logsComplete: integer('logs_complete', { mode: 'boolean' })
      .notNull()
      .default(false),
    outputTail: text('output_tail').notNull().default(''),
    processResult: text('process_result'),
    error: text('error'),
    cleanupErrors: text('cleanup_errors').notNull().default('[]'),
  },
  (table) => [
    index('quality_checks_host_idx').on(table.hostProcessId, table.id),
    check(
      'quality_check_metadata',
      sql`length(${table.name}) > 0 AND ${table.timeoutSeconds} > 0 AND ${table.area} IN ('frontend', 'backend') AND ${table.operation} IN ('lint', 'typecheck', 'build')`,
    ),
    check(
      'quality_check_state',
      sql`(${table.status} = 'running' AND ${table.endedAt} IS NULL AND ${table.durationSeconds} IS NULL AND ${table.logsComplete} = 0) OR (${table.status} IN ('passed', 'failed', 'not-started', 'timed-out', 'cancelled', 'unknown', 'evidence-failed') AND ${table.endedAt} IS NOT NULL AND ${table.durationSeconds} IS NOT NULL)`,
    ),
    check(
      'quality_check_passed',
      sql`${table.status} <> 'passed' OR (${table.logsComplete} = 1 AND ${table.exitCode} = 0 AND ${table.signal} IS NULL AND ${table.error} IS NULL)`,
    ),
  ],
);
export const runChecks = sqliteTable(
  'run_checks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id')
      .notNull()
      .references(() => runs.runId),
    hostProcessId: integer('host_process_id')
      .notNull()
      .references(() => processRecords.id),
    phaseId: integer('phase_id')
      .notNull()
      .references(() => runPhases.id),
    checkId: integer('check_id')
      .notNull()
      .references(() => qualityChecks.id),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [
    uniqueIndex('run_checks_check_idx').on(table.checkId),
    index('run_checks_host_idx').on(table.hostProcessId, table.id),
  ],
);
