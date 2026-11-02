import {
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
export const runs = sqliteTable('runs', {
  id: text('id').primaryKey(),
  workflow: text('workflow').notNull(),
  request: text('request').notNull(),
  checkout: text('checkout').notNull(),
  specification: text('specification'),
  startedAt: text('started_at').notNull(),
  endedAt: text('ended_at'),
  status: text('status', {
    enum: ['running', 'completed', 'interrupted'],
  }).notNull(),
  acceptance: text('acceptance', {
    enum: ['unknown', 'passed', 'failed'],
  }).notNull(),
  result: text('result'),
  error: text('error'),
  project: text('project'),
});
export const executions = sqliteTable(
  'executions',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => runs.id),
    attempt: integer('attempt').notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    config: text('config').notNull(),
    status: text('status', {
      enum: ['running', 'completed', 'interrupted'],
    }).notNull(),
    error: text('error'),
    cleanupErrors: text('cleanup_errors').notNull(),
  },
  (t) => [uniqueIndex('execution_attempt').on(t.runId, t.attempt)],
);
export const stages = sqliteTable(
  'stages',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => runs.id),
    key: text('key').notNull(),
    round: integer('round').notNull(),
    status: text('status', {
      enum: ['pending', 'running', 'completed', 'interrupted'],
    }).notNull(),
    result: text('result'),
  },
  (t) => [uniqueIndex('stage_identity').on(t.runId, t.key, t.round)],
);
export const attempts = sqliteTable(
  'stage_attempts',
  {
    id: text('id').primaryKey(),
    stageId: text('stage_id')
      .notNull()
      .references(() => stages.id),
    executionId: text('execution_id')
      .notNull()
      .references(() => executions.id),
    attempt: integer('attempt').notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    status: text('status', {
      enum: ['running', 'completed', 'interrupted'],
    }).notNull(),
    result: text('result'),
    error: text('error'),
  },
  (t) => [uniqueIndex('stage_attempt_order').on(t.stageId, t.attempt)],
);
export const commands = sqliteTable(
  'commands',
  {
    id: text('id').primaryKey(),
    attemptId: text('attempt_id')
      .notNull()
      .references(() => attempts.id),
    ordinal: integer('ordinal').notNull(),
    name: text('name').notNull(),
    command: text('command').notNull(),
    args: text('args').notNull(),
    cwd: text('cwd').notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    stdout: text('stdout').notNull(),
    stderr: text('stderr').notNull(),
    result: text('result'),
  },
  (t) => [uniqueIndex('command_order').on(t.attemptId, t.ordinal)],
);
export const events = sqliteTable(
  'events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    attemptId: text('attempt_id')
      .notNull()
      .references(() => attempts.id),
    identity: text('identity').notNull(),
    kind: text('kind').notNull(),
    visible: integer('visible', { mode: 'boolean' }).notNull(),
    data: text('data').notNull(),
  },
  (t) => [uniqueIndex('event_identity').on(t.attemptId, t.identity)],
);
