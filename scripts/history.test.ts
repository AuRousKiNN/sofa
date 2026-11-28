import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  HistoryQueryError,
  openHistory,
  openHistoryReader,
  validateLogRange,
} from '../dist/modules/history/index.js';
import type { History } from '../dist/modules/history/index.js';

function workspace(t: { after(action: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), 'sofa-history-'));
  const database = join(root, 'sofa.db');
  const closers: (() => void)[] = [];
  t.after(() => {
    try {
      for (const close of closers.toReversed()) close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  function track<T extends { close(): void }>(resource: T) {
    let open = true;
    const close = () => {
      if (!open) return;
      open = false;
      resource.close();
    };
    closers.push(close);
    return { value: resource, close };
  }
  return {
    root,
    database,
    write: () => track(openHistory(database)),
    read: () => track(openHistoryReader(database)),
  };
}

function startRun(
  history: History,
  input: {
    id: string;
    workflow?: string;
    checkout?: string;
    executionId?: string;
  },
) {
  const executionId = input.executionId ?? `${input.id}-execution-1`;
  history.start({
    runId: input.id,
    executionId,
    checkout: input.checkout ?? '/checkout/a',
    workflow: input.workflow ?? 'quality',
    request: { text: input.id },
    config: { version: 1, source: input.id },
    specification: null,
  });
  return { runId: input.id, executionId };
}

function logPath(root: string, runId: string, name: string): string {
  const directory = join(root, 'runs', runId);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return join(directory, name);
}

function addCommand(
  history: History,
  input: {
    id: string;
    attemptId: string;
    ordinal: number;
    stdout: string;
    stderr: string;
    name?: string;
  },
) {
  history.startCommand({
    id: input.id,
    attemptId: input.attemptId,
    ordinal: input.ordinal,
    name: input.name ?? input.id,
    command: process.execPath,
    args: ['--check'],
    cwd: '/checkout/a',
    stdout: input.stdout,
    stderr: input.stderr,
  });
}

function addEvent(
  history: History,
  attemptId: string,
  input: {
    identity: string;
    kind?: string;
    visible?: boolean;
    data?: unknown;
  },
) {
  history.recordEvent(attemptId, {
    identity: input.identity,
    kind: input.kind ?? 'tool',
    visible: input.visible ?? true,
    data: input.data ?? { marker: input.identity },
  });
}

function object(value: unknown): Record<string, unknown> {
  assert.ok(
    value !== null && typeof value === 'object' && !Array.isArray(value),
    `应为对象：${String(value)}`,
  );
  return Object.fromEntries(Object.entries(value));
}

function array(value: unknown): unknown[] {
  assert.ok(Array.isArray(value), `应为数组：${String(value)}`);
  return value;
}

function first<T>(values: readonly T[]): T {
  const value = values[0];
  if (value === undefined) assert.fail('缺少记录');
  return value;
}

function markers(events: readonly unknown[]): unknown[] {
  return events.map((event) => object(event).marker);
}

function captureQueryError(action: () => unknown): HistoryQueryError {
  try {
    action();
  } catch (error) {
    assert.ok(
      error instanceof HistoryQueryError,
      `应抛出 HistoryQueryError：${String(error)}`,
    );
    return error;
  }
  assert.fail('应抛出 HistoryQueryError');
}

function assertQueryError(
  action: () => unknown,
  code: HistoryQueryError['code'],
  message: string,
) {
  const error = captureQueryError(action);
  assert.equal(error.code, code);
  assert.equal(error.message, message);
}

await test('history 运行分页按开始时间和 ID 倒序，越界页返回空', (t) => {
  const history = workspace(t).write().value;
  const created: string[] = [];
  for (let index = 1; index <= 12; index++) {
    const id = `run-${String(index).padStart(2, '0')}`;
    startRun(history, { id, checkout: '/checkout/a' });
    created.push(id);
  }
  const descending = created.toReversed();

  const firstPage = history.page({ page: 1, pageSize: 5 });
  assert.equal(firstPage.page, 1);
  assert.equal(firstPage.pageSize, 5);
  assert.equal(firstPage.total, 12);
  assert.deepEqual(
    firstPage.runs.map((run) => run.id),
    descending.slice(0, 5),
  );

  const secondPage = history.page({ page: 2, pageSize: 5 });
  assert.equal(secondPage.total, 12);
  assert.deepEqual(
    secondPage.runs.map((run) => run.id),
    descending.slice(5, 10),
  );

  const thirdPage = history.page({ page: 3, pageSize: 5 });
  assert.equal(thirdPage.total, 12);
  assert.deepEqual(
    thirdPage.runs.map((run) => run.id),
    descending.slice(10),
  );

  const emptyPage = history.page({ page: 4, pageSize: 5 });
  assert.equal(emptyPage.total, 12);
  assert.deepEqual(emptyPage.runs, []);
});

await test('history 运行分页按 checkout 过滤并独立计数', (t) => {
  const history = workspace(t).write().value;
  const runs = [
    ['a-01', '/checkout/a'],
    ['b-01', '/checkout/b'],
    ['a-02', '/checkout/a'],
    ['b-02', '/checkout/b'],
    ['a-03', '/checkout/a'],
    ['b-03', '/checkout/b'],
    ['a-04', '/checkout/a'],
  ] as const;
  for (const [id, checkout] of runs) startRun(history, { id, checkout });

  const selected = history.page({
    page: 1,
    pageSize: 10,
    checkout: '/checkout/a',
  });
  assert.equal(selected.total, 4);
  assert.deepEqual(
    selected.runs.map((run) => run.id),
    ['a-04', 'a-03', 'a-02', 'a-01'],
  );

  const other = history.page({
    page: 1,
    pageSize: 10,
    checkout: '/checkout/b',
  });
  assert.equal(other.total, 3);
  assert.deepEqual(
    other.runs.map((run) => run.id),
    ['b-03', 'b-02', 'b-01'],
  );

  const missing = history.page({
    page: 2,
    pageSize: 10,
    checkout: '/checkout/missing',
  });
  assert.equal(missing.total, 0);
  assert.deepEqual(missing.runs, []);
});

await test('history 事件从 after 游标分页，隐藏事件不占用可见页', (t) => {
  const history = workspace(t).write().value;
  const { runId, executionId } = startRun(history, {
    id: 'run-events',
    workflow: 'scout',
  });
  const stage = history.beginStage(runId, executionId, 'builder', 0);
  const attemptId = stage.attemptId;
  addEvent(history, attemptId, { identity: 'e1', data: { marker: 'e1' } });
  addEvent(history, attemptId, {
    identity: 'hidden-1',
    visible: false,
    data: { marker: 'hidden-1' },
  });
  addEvent(history, attemptId, {
    identity: 'e2',
    kind: 'message',
    data: { marker: 'e2' },
  });
  addEvent(history, attemptId, { identity: 'e3', data: { marker: 'e3' } });
  addEvent(history, attemptId, {
    identity: 'hidden-2',
    visible: false,
    data: { marker: 'hidden-2' },
  });
  addEvent(history, attemptId, {
    identity: 'e4',
    kind: 'message',
    data: { marker: 'e4' },
  });
  addEvent(history, attemptId, { identity: 'e5', data: { marker: 'e5' } });

  const firstPage = history.events(runId, { after: 0, limit: 1 });
  assert.ok(firstPage);
  assert.deepEqual(
    firstPage.events.map((event) => event.id),
    [1],
  );
  assert.deepEqual(markers(firstPage.events), ['e1']);
  assert.equal(firstPage.nextCursor, 1);
  assert.equal(firstPage.hasMore, true);

  const secondPage = history.events(runId, { after: 1, limit: 2 });
  assert.ok(secondPage);
  assert.deepEqual(
    secondPage.events.map((event) => event.id),
    [3, 4],
  );
  assert.deepEqual(markers(secondPage.events), ['e2', 'e3']);
  assert.equal(secondPage.nextCursor, 4);
  assert.equal(secondPage.hasMore, true);

  const thirdPage = history.events(runId, { after: 4, limit: 2 });
  assert.ok(thirdPage);
  assert.deepEqual(
    thirdPage.events.map((event) => event.id),
    [6, 7],
  );
  assert.deepEqual(markers(thirdPage.events), ['e4', 'e5']);
  assert.equal(thirdPage.nextCursor, 7);
  assert.equal(thirdPage.hasMore, false);

  const exactLimit = history.events(runId, { after: 0, limit: 5 });
  assert.ok(exactLimit);
  assert.deepEqual(markers(exactLimit.events), ['e1', 'e2', 'e3', 'e4', 'e5']);
  assert.equal(exactLimit.nextCursor, 7);
  assert.equal(exactLimit.hasMore, false);

  const afterEnd = history.events(runId, { after: 7, limit: 2 });
  assert.ok(afterEnd);
  assert.deepEqual(afterEnd.events, []);
  assert.equal(afterEnd.nextCursor, 7);
  assert.equal(afterEnd.hasMore, false);

  const beyondEnd = history.events(runId, { after: 100, limit: 2 });
  assert.ok(beyondEnd);
  assert.deepEqual(beyondEnd.events, []);
  assert.equal(beyondEnd.nextCursor, 100);
  assert.equal(beyondEnd.hasMore, false);
});

await test('history 事件按运行和尝试筛选', (t) => {
  const history = workspace(t).write().value;
  const firstRun = startRun(history, { id: 'run-filter-a' });
  const secondRun = startRun(history, { id: 'run-filter-b' });
  const firstStage = history.beginStage(
    firstRun.runId,
    firstRun.executionId,
    'builder',
    0,
  );
  const secondStage = history.beginStage(
    firstRun.runId,
    firstRun.executionId,
    'reviewer',
    0,
  );
  const otherStage = history.beginStage(
    secondRun.runId,
    secondRun.executionId,
    'builder',
    0,
  );
  addEvent(history, firstStage.attemptId, {
    identity: 'a1',
    data: { marker: 'a1' },
  });
  addEvent(history, secondStage.attemptId, {
    identity: 'a2',
    data: { marker: 'a2' },
  });
  addEvent(history, otherStage.attemptId, {
    identity: 'b1',
    data: { marker: 'b1' },
  });

  const allFirst = history.events(firstRun.runId, { after: 0, limit: 10 });
  assert.ok(allFirst);
  assert.deepEqual(markers(allFirst.events), ['a1', 'a2']);
  assert.deepEqual(
    allFirst.events.map((event) => [event.stage, event.round, event.attemptId]),
    [
      ['builder', 0, firstStage.attemptId],
      ['reviewer', 0, secondStage.attemptId],
    ],
  );

  const selected = history.events(firstRun.runId, {
    after: 0,
    limit: 10,
    attemptId: firstStage.attemptId,
  });
  assert.ok(selected);
  assert.deepEqual(markers(selected.events), ['a1']);

  const allSecond = history.events(secondRun.runId, { after: 0, limit: 10 });
  assert.ok(allSecond);
  assert.deepEqual(markers(allSecond.events), ['b1']);
});

await test('history 事件数据与身份字段合并时身份字段优先', (t) => {
  const history = workspace(t).write().value;
  const { runId, executionId } = startRun(history, {
    id: 'run-merge',
    workflow: 'scout',
  });
  const stage = history.beginStage(runId, executionId, 'builder', 0);
  addEvent(history, stage.attemptId, {
    identity: 'merged',
    data: {
      id: 999,
      runId: 'fake-run',
      stageId: 'fake-stage',
      stage: 'fake-key',
      round: 42,
      attemptId: 'fake-attempt',
      attempt: 42,
      executionId: 'fake-execution',
      payload: { nested: ['kept'] },
    },
  });

  const result = history.events(runId, { after: 0, limit: 10 });
  assert.ok(result);
  const event = object(first(result.events));
  assert.equal(event.id, 1);
  assert.equal(event.runId, runId);
  assert.equal(event.stageId, stage.stageId);
  assert.equal(event.stage, 'builder');
  assert.equal(event.round, 0);
  assert.equal(event.attemptId, stage.attemptId);
  assert.equal(event.attempt, 1);
  assert.equal(event.executionId, executionId);
  assert.deepEqual(event.payload, { nested: ['kept'] });
});

await test('history 同一尝试的事件身份幂等，不同尝试可复用身份', (t) => {
  const history = workspace(t).write().value;
  const { runId, executionId } = startRun(history, { id: 'run-dedupe' });
  const firstAttempt = history.beginStage(runId, executionId, 'builder', 0);
  const secondAttempt = history.beginStage(runId, executionId, 'builder', 0);

  addEvent(history, firstAttempt.attemptId, {
    identity: 'same',
    data: { marker: 'first' },
  });
  addEvent(history, firstAttempt.attemptId, {
    identity: 'same',
    data: { marker: 'second' },
  });
  addEvent(history, secondAttempt.attemptId, {
    identity: 'same',
    data: { marker: 'third' },
  });

  const firstPage = history.events(runId, {
    after: 0,
    limit: 10,
    attemptId: firstAttempt.attemptId,
  });
  assert.ok(firstPage);
  assert.deepEqual(
    firstPage.events.map((event) => event.id),
    [1],
  );
  assert.deepEqual(markers(firstPage.events), ['first']);

  const secondPage = history.events(runId, {
    after: 0,
    limit: 10,
    attemptId: secondAttempt.attemptId,
  });
  assert.ok(secondPage);
  assert.equal(secondPage.events.length, 1);
  assert.deepEqual(markers(secondPage.events), ['third']);

  const all = history.events(runId, { after: 0, limit: 10 });
  assert.ok(all);
  assert.deepEqual(markers(all.events), ['first', 'third']);
});

await test('history recentTools 只返回最近三条可见工具事件并倒序', (t) => {
  const history = workspace(t).write().value;
  const { runId, executionId } = startRun(history, {
    id: 'run-recent',
    workflow: 'scout',
  });
  const stage = history.beginStage(runId, executionId, 'builder', 0);
  addEvent(history, stage.attemptId, { identity: 't1' });
  addEvent(history, stage.attemptId, { identity: 'm1', kind: 'message' });
  addEvent(history, stage.attemptId, {
    identity: 'h1',
    visible: false,
  });
  addEvent(history, stage.attemptId, { identity: 't2' });
  addEvent(history, stage.attemptId, { identity: 't3' });
  addEvent(history, stage.attemptId, { identity: 't4' });

  const summary = first(history.page({ page: 1, pageSize: 10 }).runs);
  assert.deepEqual(
    summary.recentTools.map((event) => event.id),
    [6, 5, 4],
  );
  assert.deepEqual(markers(summary.recentTools), ['t4', 't3', 't2']);
});

await test('history 运行分页汇总阶段状态进度', (t) => {
  const history = workspace(t).write().value;
  const { runId, executionId } = startRun(history, { id: 'run-progress' });
  const completed = history.beginStage(runId, executionId, 'builder', 0);
  history.finishStage(completed, { status: 'completed', result: { ok: true } });
  const interrupted = history.beginStage(runId, executionId, 'reviewer', 0);
  history.finishStage(interrupted, {
    status: 'interrupted',
    result: { ok: false },
    error: '中断',
  });
  history.beginStage(runId, executionId, 'quality', 0);

  const summary = first(history.page({ page: 1, pageSize: 10 }).runs);
  assert.deepEqual(summary.stageProgress, {
    total: 3,
    completed: 1,
    running: 1,
    interrupted: 1,
    pending: 0,
  });
});

await test('history build 用量按阶段保留最新记录并列出全部尝试', (t) => {
  const history = workspace(t).write().value;
  const { runId, executionId } = startRun(history, {
    id: 'run-usage-build',
    workflow: 'build',
  });
  const usage1 = { total: { totalTokens: 10 } };
  const usage2 = { total: { totalTokens: 25 } };
  const usage3 = { total: { totalTokens: 7 } };

  const builder1 = history.beginStage(runId, executionId, 'builder', 0);
  history.recordAttempt(builder1.attemptId, { role: 'builder', usage: usage1 });
  history.finishStage(builder1, {
    status: 'interrupted',
    result: { role: 'builder', usage: usage1 },
    error: '中断',
  });
  const builder2 = history.beginStage(runId, executionId, 'builder', 0);
  history.recordAttempt(builder2.attemptId, { role: 'builder', usage: usage2 });
  history.finishStage(builder2, {
    status: 'completed',
    result: { role: 'builder', usage: usage2 },
  });
  const reviewer = history.beginStage(runId, executionId, 'reviewer', 0);
  history.recordAttempt(reviewer.attemptId, {
    role: 'reviewer',
    usage: usage3,
  });
  history.finishStage(reviewer, {
    status: 'completed',
    result: { role: 'reviewer', usage: usage3 },
  });
  const broken = history.beginStage(runId, executionId, 'broken', 0);
  history.recordAttempt(broken.attemptId, { role: 'builder' });
  history.finishStage(broken, {
    status: 'completed',
    result: { role: 'builder' },
  });

  const detail = history.detail(runId);
  assert.ok(detail);
  const recorded = new Map(
    detail.usageByAttempt.map((row) => [row.attemptId, row]),
  );
  assert.equal(recorded.size, 3);
  assert.deepEqual(recorded.get(builder1.attemptId)?.usage, usage1);
  assert.deepEqual(recorded.get(builder2.attemptId)?.usage, usage2);
  assert.deepEqual(recorded.get(reviewer.attemptId)?.usage, usage3);
  assert.equal(recorded.has(broken.attemptId), false);
  assert.deepEqual(
    detail.usageByAttempt.map((row) => row.executionId),
    [executionId, executionId, executionId],
  );

  const usage = array(detail.usage).map(object);
  usage.sort((left, right) =>
    String(left.role).localeCompare(String(right.role)),
  );
  assert.deepEqual(usage, [
    { round: 0, role: 'builder', usage: usage2 },
    { round: 0, role: 'reviewer', usage: usage3 },
  ]);

  const summary = first(history.page({ page: 1, pageSize: 10 }).runs);
  assert.deepEqual(summary.usage, detail.usage);
  assert.deepEqual(summary.usageByAttempt, detail.usageByAttempt);
});

await test('history 非汇总工作流只返回最近保存的用量', (t) => {
  const history = workspace(t).write().value;
  const { runId, executionId } = startRun(history, {
    id: 'run-usage-scalar',
    workflow: 'scout',
  });
  const usage1 = { total: { totalTokens: 11 } };
  const usage2 = { total: { totalTokens: 19 } };
  const stage = history.beginStage(runId, executionId, 'scout', 0);
  history.recordAttempt(stage.attemptId, { role: 'scout', usage: usage1 });
  history.finishStage(stage, {
    status: 'interrupted',
    result: { role: 'scout', usage: usage1 },
    error: '中断',
  });

  const resumedExecution = 'run-usage-scalar-execution-2';
  history.resume({
    runId,
    executionId: resumedExecution,
    config: { version: 2 },
  });
  const resumed = history.beginStage(runId, resumedExecution, 'scout', 0);
  history.recordAttempt(resumed.attemptId, { role: 'scout', usage: usage2 });
  history.finishStage(resumed, {
    status: 'completed',
    result: { role: 'scout', usage: usage2 },
  });

  const detail = history.detail(runId);
  assert.ok(detail);
  assert.deepEqual(detail.usage, usage2);
  assert.deepEqual(
    detail.usageByAttempt.map((row) => row.usage),
    [usage1, usage2],
  );
  assert.deepEqual(
    first(detail.stages).attempts.map((attempt) => attempt.executionId),
    [executionId, resumedExecution],
  );
  assert.deepEqual(
    detail.executions.map((execution) => execution.attempt),
    [1, 2],
  );
});

await test('history 没有有效角色记录时用量为空', (t) => {
  const history = workspace(t).write().value;
  const { runId, executionId } = startRun(history, {
    id: 'run-usage-empty',
    workflow: 'build',
  });
  const empty = history.beginStage(runId, executionId, 'builder', 0);
  history.recordAttempt(empty.attemptId, null);
  const missingUsage = history.beginStage(runId, executionId, 'reviewer', 0);
  history.recordAttempt(missingUsage.attemptId, { role: 'reviewer' });

  const detail = history.detail(runId);
  assert.ok(detail);
  assert.deepEqual(detail.usage, null);
  assert.deepEqual(detail.usageByAttempt, []);
  const summary = first(history.page({ page: 1, pageSize: 10 }).runs);
  assert.deepEqual(summary.usage, null);
  assert.deepEqual(summary.usageByAttempt, []);
});

await test('history 只读连接读取已提交详情、分页、事件与日志', (t) => {
  const space = workspace(t);
  const writer = space.write();
  const { runId, executionId } = startRun(writer.value, {
    id: 'run-reader',
    workflow: 'build',
  });
  const stage = writer.value.beginStage(runId, executionId, 'builder', 0);
  const stdout = logPath(space.root, runId, 'reader.stdout.log');
  const stderr = logPath(space.root, runId, 'reader.stderr.log');
  writeFileSync(stdout, 'reader output');
  writeFileSync(stderr, '');
  addCommand(writer.value, {
    id: 'command-reader',
    attemptId: stage.attemptId,
    ordinal: 0,
    stdout,
    stderr,
  });
  addEvent(writer.value, stage.attemptId, {
    identity: 'reader-event',
    data: { marker: 'reader-event' },
  });
  writer.value.recordAttempt(stage.attemptId, {
    role: 'builder',
    usage: { total: { totalTokens: 3 } },
  });
  writer.value.finishStage(stage, {
    status: 'completed',
    result: { role: 'builder' },
  });
  writer.value.finish({
    runId,
    executionId,
    status: 'completed',
    result: { passed: true },
    error: null,
    cleanupErrors: [],
  });
  writer.close();

  const reader = space.read().value;
  const detail = reader.detail(runId);
  assert.ok(detail);
  assert.equal(detail.status, 'completed');
  assert.equal(detail.observation, 'completed');
  assert.deepEqual(detail.request, { text: runId });
  assert.equal(reader.list().length, 1);
  assert.equal(reader.page({ page: 1, pageSize: 10 }).total, 1);

  const events = reader.events(runId, { after: 0, limit: 10 });
  assert.ok(events);
  assert.deepEqual(markers(events.events), ['reader-event']);
  assert.deepEqual(
    reader.logCommands(runId).map((command) => command.id),
    ['command-reader'],
  );
  assert.equal(
    reader
      .readLog(runId, {
        command: 'command-reader',
        stream: 'stdout',
        offset: 0,
        limit: 100,
      })
      .toString(),
    'reader output',
  );
});

await test('history 命令列表只包含本运行命令并按序号返回', (t) => {
  const space = workspace(t);
  const history = space.write().value;
  const firstRun = startRun(history, { id: 'run-logs-a' });
  const secondRun = startRun(history, { id: 'run-logs-b' });
  const firstStage = history.beginStage(
    firstRun.runId,
    firstRun.executionId,
    'quality',
    0,
  );
  const secondStage = history.beginStage(
    secondRun.runId,
    secondRun.executionId,
    'quality',
    0,
  );
  const paths: string[] = [];
  for (const [id, ordinal] of [
    ['c0', 0],
    ['c1', 1],
    ['c2', 2],
  ] as const) {
    const stdout = logPath(space.root, firstRun.runId, `${id}.stdout.log`);
    const stderr = logPath(space.root, firstRun.runId, `${id}.stderr.log`);
    paths.push(stdout, stderr);
    addCommand(history, {
      id,
      attemptId: firstStage.attemptId,
      ordinal,
      stdout,
      stderr,
    });
  }
  const otherStdout = logPath(space.root, secondRun.runId, 'other.stdout.log');
  const otherStderr = logPath(space.root, secondRun.runId, 'other.stderr.log');
  paths.push(otherStdout, otherStderr);
  addCommand(history, {
    id: 'other',
    attemptId: secondStage.attemptId,
    ordinal: 0,
    stdout: otherStdout,
    stderr: otherStderr,
  });

  assert.deepEqual(
    history.logCommands(firstRun.runId).map((command) => command.id),
    ['c0', 'c1', 'c2'],
  );
  assert.deepEqual(
    history.logCommands(secondRun.runId).map((command) => command.id),
    ['other'],
  );
  for (const path of paths) writeFileSync(path, '');
});

await test('history 日志按命令、流、偏移和长度读取并在末尾截断', (t) => {
  const space = workspace(t);
  const history = space.write().value;
  const { runId, executionId } = startRun(history, { id: 'run-log-range' });
  const stage = history.beginStage(runId, executionId, 'quality', 0);
  const firstStdout = logPath(space.root, runId, 'first.stdout.log');
  const firstStderr = logPath(space.root, runId, 'first.stderr.log');
  const secondStdout = logPath(space.root, runId, 'second.stdout.log');
  const secondStderr = logPath(space.root, runId, 'second.stderr.log');
  writeFileSync(firstStdout, 'abcdef');
  writeFileSync(firstStderr, 'failure');
  writeFileSync(secondStdout, 'XYZ');
  writeFileSync(secondStderr, '');
  addCommand(history, {
    id: 'first',
    attemptId: stage.attemptId,
    ordinal: 0,
    stdout: firstStdout,
    stderr: firstStderr,
  });
  addCommand(history, {
    id: 'second',
    attemptId: stage.attemptId,
    ordinal: 1,
    stdout: secondStdout,
    stderr: secondStderr,
  });

  assert.deepEqual(
    history.readLog(runId, {
      command: 'first',
      stream: 'stdout',
      offset: 1,
      limit: 3,
    }),
    Buffer.from('bcd'),
  );
  assert.deepEqual(
    history.readLog(runId, {
      command: 'first',
      stream: 'stderr',
      offset: 2,
      limit: 3,
    }),
    Buffer.from('ilu'),
  );
  assert.deepEqual(
    history.readLog(runId, {
      command: 'second',
      stream: 'stdout',
      offset: 0,
      limit: 10,
    }),
    Buffer.from('XYZ'),
  );
  assert.deepEqual(
    history.readLog(runId, {
      command: 'first',
      stream: 'stdout',
      offset: 5,
      limit: 10,
    }),
    Buffer.from('f'),
  );
  assert.deepEqual(
    history.readLog(runId, {
      command: 'first',
      stream: 'stdout',
      offset: 6,
      limit: 10,
    }),
    Buffer.alloc(0),
  );
  assert.deepEqual(
    history.readLog(runId, {
      command: 'first',
      stream: 'stdout',
      offset: 999,
      limit: 10,
    }),
    Buffer.alloc(0),
  );
  assert.deepEqual(
    history.readLog(runId, {
      command: 'second',
      stream: 'stderr',
      offset: 0,
      limit: 10,
    }),
    Buffer.alloc(0),
  );
});

await test('history 日志按字节截断而不按字符截断', (t) => {
  const space = workspace(t);
  const history = space.write().value;
  const { runId, executionId } = startRun(history, { id: 'run-log-bytes' });
  const stage = history.beginStage(runId, executionId, 'quality', 0);
  const stdout = logPath(space.root, runId, 'bytes.stdout.log');
  const stderr = logPath(space.root, runId, 'bytes.stderr.log');
  writeFileSync(stdout, '你好');
  writeFileSync(stderr, '');
  addCommand(history, {
    id: 'bytes',
    attemptId: stage.attemptId,
    ordinal: 0,
    stdout,
    stderr,
  });

  assert.deepEqual(
    history.readLog(runId, {
      command: 'bytes',
      stream: 'stdout',
      offset: 3,
      limit: 3,
    }),
    Buffer.from('好'),
  );
  assert.deepEqual(
    history.readLog(runId, {
      command: 'bytes',
      stream: 'stdout',
      offset: 1,
      limit: 2,
    }),
    Buffer.from([0xbd, 0xa0]),
  );
  assert.deepEqual(
    history.readLog(runId, {
      command: 'bytes',
      stream: 'stdout',
      offset: 0,
      limit: 1048576,
    }),
    Buffer.from('你好'),
  );
});

await test('history validateLogRange 接受边界并拒绝负数、小数与超长范围', (t) => {
  const space = workspace(t);
  const history = space.write().value;
  const { runId, executionId } = startRun(history, { id: 'run-log-query' });
  const stage = history.beginStage(runId, executionId, 'quality', 0);
  const stdout = logPath(space.root, runId, 'query.stdout.log');
  const stderr = logPath(space.root, runId, 'query.stderr.log');
  writeFileSync(stdout, 'abcdef');
  writeFileSync(stderr, '');
  addCommand(history, {
    id: 'query',
    attemptId: stage.attemptId,
    ordinal: 0,
    stdout,
    stderr,
  });

  assert.equal(
    validateLogRange({
      stream: 'stdout',
      offset: Number.MAX_SAFE_INTEGER,
      limit: 1048576,
    }),
    'stdout',
  );
  assert.equal(
    validateLogRange({ stream: 'stderr', offset: 0, limit: 1 }),
    'stderr',
  );

  const invalid: Array<
    [{ stream: string; offset: number; limit: number }, string]
  > = [
    [
      { stream: 'stdin', offset: 0, limit: 1 },
      'stream 必须为 stdout 或 stderr',
    ],
    [{ stream: 'stdout', offset: -1, limit: 1 }, 'offset 必须为非负安全整数'],
    [{ stream: 'stdout', offset: 1.5, limit: 1 }, 'offset 必须为非负安全整数'],
    [
      { stream: 'stdout', offset: Number.NaN, limit: 1 },
      'offset 必须为非负安全整数',
    ],
    [
      { stream: 'stdout', offset: Number.POSITIVE_INFINITY, limit: 1 },
      'offset 必须为非负安全整数',
    ],
    [
      { stream: 'stdout', offset: Number.MAX_SAFE_INTEGER + 1, limit: 1 },
      'offset 必须为非负安全整数',
    ],
    [{ stream: 'stdout', offset: 0, limit: 0 }, 'limit 必须为 1–1048576'],
    [{ stream: 'stdout', offset: 0, limit: -1 }, 'limit 必须为 1–1048576'],
    [{ stream: 'stdout', offset: 0, limit: 1.5 }, 'limit 必须为 1–1048576'],
    [{ stream: 'stdout', offset: 0, limit: 1048577 }, 'limit 必须为 1–1048576'],
  ];
  for (const [input, message] of invalid) {
    const error = captureQueryError(() => validateLogRange(input));
    assert.equal(error.code, 'invalid_query');
    assert.equal(error.message, message);
  }

  assertQueryError(
    () =>
      history.readLog(runId, {
        command: 'query',
        stream: 'stdout',
        offset: -1,
        limit: 1,
      }),
    'invalid_query',
    'offset 必须为非负安全整数',
  );
  assertQueryError(
    () =>
      history.readLog(runId, {
        command: 'query',
        stream: 'stdout',
        offset: 0,
        limit: 1048577,
      }),
    'invalid_query',
    'limit 必须为 1–1048576',
  );
});

await test('history 拒绝 FIFO 和目录等非普通日志文件', (t) => {
  const space = workspace(t);
  const history = space.write().value;
  const { runId, executionId } = startRun(history, { id: 'run-log-special' });
  const stage = history.beginStage(runId, executionId, 'quality', 0);
  const fifo = logPath(space.root, runId, 'fifo.stdout.log');
  const directory = logPath(space.root, runId, 'directory.stdout.log');
  const stderr = logPath(space.root, runId, 'special.stderr.log');
  execFileSync('mkfifo', [fifo]);
  mkdirSync(directory);
  writeFileSync(stderr, '');
  addCommand(history, {
    id: 'fifo',
    attemptId: stage.attemptId,
    ordinal: 0,
    stdout: fifo,
    stderr,
  });
  addCommand(history, {
    id: 'directory',
    attemptId: stage.attemptId,
    ordinal: 1,
    stdout: directory,
    stderr,
  });

  for (const command of ['fifo', 'directory'])
    assertQueryError(
      () =>
        history.readLog(runId, {
          command,
          stream: 'stdout',
          offset: 0,
          limit: 10,
        }),
      'invalid_log',
      '日志引用不是普通文件',
    );
});

await test('history 拒绝直接指向和经符号链接逃逸运行目录的日志', (t) => {
  const space = workspace(t);
  const history = space.write().value;
  const { runId, executionId } = startRun(history, { id: 'run-log-escape' });
  const stage = history.beginStage(runId, executionId, 'quality', 0);
  const outside = join(space.root, 'outside.log');
  const stderr = logPath(space.root, runId, 'escape.stderr.log');
  const linked = logPath(space.root, runId, 'linked.stdout.log');
  writeFileSync(outside, '不得读取');
  writeFileSync(stderr, '');
  symlinkSync(outside, linked);
  addCommand(history, {
    id: 'direct',
    attemptId: stage.attemptId,
    ordinal: 0,
    stdout: outside,
    stderr,
  });
  addCommand(history, {
    id: 'symlink',
    attemptId: stage.attemptId,
    ordinal: 1,
    stdout: linked,
    stderr,
  });

  for (const command of ['direct', 'symlink'])
    assertQueryError(
      () =>
        history.readLog(runId, {
          command,
          stream: 'stdout',
          offset: 0,
          limit: 10,
        }),
      'invalid_log',
      '日志引用超出运行目录',
    );
});

await test('history 拒绝跨运行的命令与未知命令', (t) => {
  const space = workspace(t);
  const history = space.write().value;
  const firstRun = startRun(history, { id: 'run-command-a' });
  const secondRun = startRun(history, { id: 'run-command-b' });
  const firstStage = history.beginStage(
    firstRun.runId,
    firstRun.executionId,
    'quality',
    0,
  );
  const secondStage = history.beginStage(
    secondRun.runId,
    secondRun.executionId,
    'quality',
    0,
  );
  const firstStdout = logPath(space.root, firstRun.runId, 'a.stdout.log');
  const firstStderr = logPath(space.root, firstRun.runId, 'a.stderr.log');
  const secondStdout = logPath(space.root, secondRun.runId, 'b.stdout.log');
  const secondStderr = logPath(space.root, secondRun.runId, 'b.stderr.log');
  writeFileSync(firstStdout, 'a');
  writeFileSync(firstStderr, '');
  writeFileSync(secondStdout, 'b');
  writeFileSync(secondStderr, '');
  addCommand(history, {
    id: 'command-a',
    attemptId: firstStage.attemptId,
    ordinal: 0,
    stdout: firstStdout,
    stderr: firstStderr,
  });
  addCommand(history, {
    id: 'command-b',
    attemptId: secondStage.attemptId,
    ordinal: 0,
    stdout: secondStdout,
    stderr: secondStderr,
  });

  assertQueryError(
    () =>
      history.readLog(firstRun.runId, {
        command: 'command-b',
        stream: 'stdout',
        offset: 0,
        limit: 10,
      }),
    'command_not_found',
    '本运行中不存在命令：command-b',
  );
  assertQueryError(
    () =>
      history.readLog(secondRun.runId, {
        command: 'command-a',
        stream: 'stdout',
        offset: 0,
        limit: 10,
      }),
    'command_not_found',
    '本运行中不存在命令：command-a',
  );
  assertQueryError(
    () =>
      history.readLog(firstRun.runId, {
        command: 'missing',
        stream: 'stdout',
        offset: 0,
        limit: 10,
      }),
    'command_not_found',
    '本运行中不存在命令：missing',
  );
});

await test('history 拒绝跨运行和未知尝试查询', (t) => {
  const history = workspace(t).write().value;
  const firstRun = startRun(history, { id: 'run-attempt-a' });
  const secondRun = startRun(history, { id: 'run-attempt-b' });
  const secondStage = history.beginStage(
    secondRun.runId,
    secondRun.executionId,
    'builder',
    0,
  );

  assertQueryError(
    () => history.attempt(firstRun.runId, secondStage.attemptId),
    'attempt_not_found',
    `本运行中不存在尝试：${secondStage.attemptId}`,
  );
  assertQueryError(
    () => history.attempt(firstRun.runId, 'missing'),
    'attempt_not_found',
    '本运行中不存在尝试：missing',
  );
  assertQueryError(
    () =>
      history.events(firstRun.runId, {
        after: 0,
        limit: 10,
        attemptId: secondStage.attemptId,
      }),
    'attempt_not_found',
    `本运行中不存在尝试：${secondStage.attemptId}`,
  );
  assertQueryError(
    () =>
      history.events(firstRun.runId, {
        after: 0,
        limit: 10,
        attemptId: 'missing',
      }),
    'attempt_not_found',
    '本运行中不存在尝试：missing',
  );
});

await test('history 未知运行查询返回空或 run_not_found', (t) => {
  const history = workspace(t).write().value;

  assert.equal(history.detail('missing'), null);
  assert.equal(history.events('missing', { after: 0, limit: 10 }), null);
  assert.deepEqual(history.list('/checkout/missing'), []);
  assertQueryError(
    () => history.logCommands('missing'),
    'run_not_found',
    '运行不存在：missing',
  );
  assertQueryError(
    () => history.attempt('missing', 'missing-attempt'),
    'run_not_found',
    '运行不存在：missing',
  );
  assertQueryError(
    () =>
      history.readLog('missing', {
        command: 'missing-command',
        stream: 'stdout',
        offset: 0,
        limit: 10,
      }),
    'run_not_found',
    '运行不存在：missing',
  );
  assertQueryError(
    () => history.background('missing', 'retro'),
    'run_not_found',
    '运行不存在：missing',
  );
});

await test('history 尝试详情返回阶段、按序号命令、执行配置与 review-base', (t) => {
  const space = workspace(t);
  const history = space.write().value;
  const { runId, executionId } = startRun(history, {
    id: 'run-attempt-detail',
  });
  const reviewBase = history.beginStage(runId, executionId, 'review-base', 0);
  history.finishStage(reviewBase, {
    status: 'completed',
    result: { baseline: 'main' },
  });
  const stage = history.beginStage(runId, executionId, 'builder', 0);
  const secondStdout = logPath(space.root, runId, 'second.stdout.log');
  const secondStderr = logPath(space.root, runId, 'second.stderr.log');
  const firstStdout = logPath(space.root, runId, 'first.stdout.log');
  const firstStderr = logPath(space.root, runId, 'first.stderr.log');
  for (const path of [secondStdout, secondStderr, firstStdout, firstStderr])
    writeFileSync(path, '');
  addCommand(history, {
    id: 'second',
    attemptId: stage.attemptId,
    ordinal: 1,
    stdout: secondStdout,
    stderr: secondStderr,
  });
  addCommand(history, {
    id: 'first',
    attemptId: stage.attemptId,
    ordinal: 0,
    stdout: firstStdout,
    stderr: firstStderr,
  });
  history.recordAttempt(stage.attemptId, {
    role: 'builder',
    summary: '完成',
  });
  history.finishStage(stage, {
    status: 'completed',
    result: { role: 'builder', summary: '完成' },
  });

  const detail = history.attempt(runId, stage.attemptId);
  assert.equal(detail.runId, runId);
  assert.deepEqual(detail.stage, {
    id: stage.stageId,
    key: 'builder',
    round: 0,
    status: 'completed',
  });
  assert.deepEqual(detail.attempt.result, {
    role: 'builder',
    summary: '完成',
  });
  assert.equal(detail.attempt.status, 'completed');
  assert.deepEqual(
    detail.attempt.commands.map((command) => [command.ordinal, command.id]),
    [
      [0, 'first'],
      [1, 'second'],
    ],
  );
  assert.deepEqual(
    detail.attempt.commands.map((command) => command.args),
    [['--check'], ['--check']],
  );
  assert.equal(detail.execution.id, executionId);
  assert.deepEqual(detail.execution.config, {
    version: 1,
    source: runId,
  });
  assert.deepEqual(detail.execution.cleanupErrors, []);
  assert.deepEqual(detail.reviewBase, { baseline: 'main' });
});
