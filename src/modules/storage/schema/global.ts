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

// agents 拥有调用、turn、输出与 thread；runs 仅拥有阶段关联。
export const agentCalls = sqliteTable(
  'agent_calls',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id').notNull(),
    hostProcessId: integer('host_process_id')
      .notNull()
      .references(() => processRecords.id),
    projectId: text('project_id').notNull(),
    workspacePath: text('workspace_path').notNull(),
    role: text('role', {
      enum: [
        'planner',
        'decomposer',
        'builder',
        'scout',
        'reviewer',
        'documenter',
      ],
    }).notNull(),
    model: text('model').notNull(),
    configuration: text('configuration').notNull(),
    directory: text('directory').notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    status: text('status', {
      enum: ['running', 'success', 'fail', 'cancelled', 'evidence-failed'],
    }).notNull(),
    output: text('output'),
    error: text('error'),
    cleanupErrors: text('cleanup_errors').notNull().default('[]'),
    evidenceComplete: integer('evidence_complete', { mode: 'boolean' })
      .notNull()
      .default(false),
  },
  (table) => [
    index('agent_calls_host_idx').on(table.hostProcessId, table.id),
    check(
      'agent_call_state',
      sql`(${table.status} = 'running' AND ${table.endedAt} IS NULL AND ${table.evidenceComplete} = 0) OR (${table.status} IN ('success', 'fail', 'cancelled', 'evidence-failed') AND ${table.endedAt} IS NOT NULL)`,
    ),
    check(
      'agent_call_success',
      sql`${table.status} <> 'success' OR (${table.output} IS NOT NULL AND ${table.error} IS NULL AND ${table.evidenceComplete} = 1)`,
    ),
  ],
);
export const agentTurns = sqliteTable(
  'agent_turns',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    callId: integer('call_id')
      .notNull()
      .references(() => agentCalls.id),
    sequence: integer('sequence').notNull(),
    purpose: text('purpose', {
      enum: ['initial', 'structure', 'gate'],
    }).notNull(),
    prompt: text('prompt').notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    result: text('result'),
    stdoutPath: text('stdout_path').notNull(),
    stderrPath: text('stderr_path').notNull(),
    outputPath: text('output_path').notNull(),
    logsComplete: integer('logs_complete', { mode: 'boolean' })
      .notNull()
      .default(false),
  },
  (table) => [
    uniqueIndex('agent_turn_sequence_idx').on(table.callId, table.sequence),
  ],
);
export const agentOutputs = sqliteTable('agent_outputs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  callId: integer('call_id')
    .notNull()
    .references(() => agentCalls.id),
  turnId: integer('turn_id')
    .notNull()
    .references(() => agentTurns.id),
  valid: integer('valid', { mode: 'boolean' }).notNull(),
  output: text('output'),
  error: text('error'),
  gates: text('gates').notNull(),
  recordedAt: text('recorded_at').notNull(),
});
export const agentThreads = sqliteTable(
  'agent_threads',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id').notNull(),
    role: text('role').notNull(),
    projectId: text('project_id').notNull(),
    workspacePath: text('workspace_path').notNull(),
    compatibility: text('compatibility').notNull(),
    callId: integer('call_id')
      .notNull()
      .references(() => agentCalls.id),
    threadId: text('thread_id'),
    lastTurnId: text('last_turn_id'),
    state: text('state', { enum: ['active', 'idle', 'failed'] }).notNull(),
    executablePath: text('executable_path'),
    runtimeVersion: text('runtime_version'),
    usageBaseline: text('usage_baseline'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('agent_thread_mapping_idx').on(table.runId, table.role),
    check(
      'agent_thread_state',
      sql`${table.state} IN ('active', 'idle', 'failed')`,
    ),
    check(
      'agent_thread_idle',
      sql`${table.state} <> 'idle' OR (${table.threadId} IS NOT NULL AND ${table.executablePath} IS NOT NULL AND ${table.runtimeVersion} IS NOT NULL)`,
    ),
  ],
);
export const runAgentCalls = sqliteTable(
  'run_agent_calls',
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
    callId: integer('call_id')
      .notNull()
      .references(() => agentCalls.id),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [uniqueIndex('run_agent_call_idx').on(table.callId)],
);

// delivery 管理规划绑定和逐步登记；机器索引按项目及执行工作树隔离。
export const specificationBindings = sqliteTable('specification_bindings', {
  original: text('original'),
  runId: text('run_id')
    .primaryKey()
    .references(() => runs.runId),
  projectId: text('project_id').notNull(),
  workspacePath: text('workspace_path').notNull(),
  specPath: text('spec_path').notNull(),
  mode: text('mode', { enum: ['new', 'revise'] }).notNull(),
});
export const specificationPublications = sqliteTable(
  'specification_publications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id')
      .notNull()
      .references(() => runs.runId),
    hostProcessId: integer('host_process_id')
      .notNull()
      .references(() => processRecords.id),
    callId: integer('call_id')
      .notNull()
      .references(() => agentCalls.id),
    projectId: text('project_id').notNull(),
    workspacePath: text('workspace_path').notNull(),
    specPath: text('spec_path').notNull(),
    revision: integer('revision').notNull(),
    sha256: text('sha256').notNull(),
    plannerStatus: text('planner_status', {
      enum: ['success', 'fail'],
    }).notNull(),
    state: text('state', {
      enum: ['registered', 'overview-written', 'indexed'],
    }).notNull(),
    contents: text('contents').notNull(),
    error: text('error'),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [
    uniqueIndex('specification_publication_call_idx').on(table.callId),
    index('specification_publication_run_idx').on(table.runId, table.id),
  ],
);
export const specificationIndex = sqliteTable(
  'specification_index',
  {
    projectId: text('project_id').notNull(),
    workspacePath: text('workspace_path').notNull(),
    specKey: text('spec_key').notNull(),
    specPath: text('spec_path').notNull(),
    revision: integer('revision').notNull(),
    sha256: text('sha256').notNull(),
    title: text('title').notNull(),
  },
  (table) => [
    uniqueIndex('specification_index_workspace_idx').on(
      table.projectId,
      table.workspacePath,
      table.specKey,
    ),
  ],
);

// delivery 管理拆分目标、有效定义登记与按执行树隔离的可重建缓存。
export const decompositionBindings = sqliteTable('decomposition_bindings', {
  runId: text('run_id')
    .primaryKey()
    .references(() => runs.runId),
  projectId: text('project_id').notNull(),
  workspacePath: text('workspace_path').notNull(),
  specPath: text('spec_path').notNull(),
  specSha256: text('spec_sha256').notNull(),
  outputDirectory: text('output_directory').notNull(),
});
export const decompositionPublications = sqliteTable(
  'decomposition_publications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id')
      .notNull()
      .references(() => runs.runId),
    hostProcessId: integer('host_process_id')
      .notNull()
      .references(() => processRecords.id),
    callId: integer('call_id')
      .notNull()
      .references(() => agentCalls.id),
    projectId: text('project_id').notNull(),
    workspacePath: text('workspace_path').notNull(),
    specPath: text('spec_path').notNull(),
    ticketSetPath: text('ticket_set_path').notNull(),
    revision: integer('revision').notNull(),
    specRevision: integer('spec_revision').notNull(),
    specSha256: text('spec_sha256').notNull(),
    state: text('state', {
      enum: ['registered', 'overview-written', 'indexed'],
    }).notNull(),
    contents: text('contents').notNull(),
    error: text('error'),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [
    uniqueIndex('decomposition_publication_call_idx').on(table.callId),
    index('decomposition_publication_run_idx').on(table.runId, table.id),
  ],
);
export const taskIndex = sqliteTable(
  'task_index',
  {
    projectId: text('project_id').notNull(),
    workspacePath: text('workspace_path').notNull(),
    specKey: text('spec_key').notNull(),
    specPath: text('spec_path').notNull(),
    ticketSetPath: text('ticket_set_path').notNull(),
    specRevision: integer('spec_revision').notNull(),
    specSha256: text('spec_sha256').notNull(),
    revision: integer('revision').notNull(),
    contents: text('contents').notNull(),
  },
  (table) => [
    uniqueIndex('task_index_workspace_idx').on(
      table.projectId,
      table.workspacePath,
      table.specKey,
    ),
  ],
);

// delivery 拥有专用检查点、不可变评审回执、分步发布与范围验收。
export const deliveryCheckpoints = sqliteTable(
  'delivery_checkpoints',
  {
    runId: text('run_id')
      .primaryKey()
      .references(() => runs.runId),
    hostProcessId: integer('host_process_id')
      .notNull()
      .references(() => processRecords.id),
    projectId: text('project_id').notNull(),
    workspacePath: text('workspace_path').notNull(),
    specPath: text('spec_path').notNull(),
    status: text('status', {
      enum: ['running', 'stopped', 'completed'],
    }).notNull(),
    checkpoint: text('checkpoint').notNull(),
    facts: text('facts').notNull(),
    error: text('error'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    check(
      'delivery_checkpoint_status',
      sql`${table.status} IN ('running', 'stopped', 'completed')`,
    ),
  ],
);
export const deliveryReviews = sqliteTable('delivery_reviews', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id')
    .notNull()
    .references(() => runs.runId),
  callId: integer('call_id')
    .notNull()
    .unique()
    .references(() => agentCalls.id),
  baseline: text('baseline').notNull(),
  receiptPath: text('receipt_path').notNull(),
  contents: text('contents').notNull(),
});
export const deliveryPublications = sqliteTable(
  'delivery_publications',
  {
    executionId: text('execution_id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => runs.runId),
    state: text('state', {
      enum: [
        'drafting',
        'prepared',
        'report-written',
        'overview-written',
        'published',
      ],
    }).notNull(),
    finishState: text('finish_state', {
      enum: ['pending_finish', 'pending_projection', 'projected', 'synced'],
    }).notNull(),
    contents: text('contents').notNull(),
    commitSha: text('commit_sha'),
    projectionCommitSha: text('projection_commit_sha'),
    accepted: integer('accepted', { mode: 'boolean' }),
    finishedAt: text('finished_at'),
    error: text('error'),
  },
  (table) => [
    check(
      'delivery_publication_state',
      sql`${table.state} IN ('drafting', 'prepared', 'report-written', 'overview-written', 'published')`,
    ),
    check(
      'delivery_finish_state',
      sql`${table.finishState} IN ('pending_finish', 'pending_projection', 'projected', 'synced')`,
    ),
    check(
      'delivery_finish_facts',
      sql`(${table.finishState} = 'pending_finish' AND ${table.accepted} IS NULL AND ${table.finishedAt} IS NULL) OR (${table.finishState} != 'pending_finish' AND ${table.accepted} IS NOT NULL AND ${table.accepted} IN (0, 1) AND ${table.finishedAt} IS NOT NULL)`,
    ),
  ],
);
export const scopeAcceptances = sqliteTable(
  'scope_acceptances',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    executionId: text('execution_id')
      .notNull()
      .unique()
      .references(() => deliveryPublications.executionId),
    runId: text('run_id')
      .notNull()
      .references(() => runs.runId),
    projectId: text('project_id').notNull(),
    workspacePath: text('workspace_path').notNull(),
    specPath: text('spec_path').notNull(),
    baseline: text('baseline').notNull(),
    accepted: integer('accepted', { mode: 'boolean' }).notNull(),
    contents: text('contents').notNull(),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [
    check('scope_acceptance_value', sql`${table.accepted} IN (0, 1)`),
  ],
);
