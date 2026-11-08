import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openHistory } from '../dist/modules/history/index.js';
import { array, object } from './fixtures/harness.ts';

function fixture(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), 'sofa-quality-evidence-'));
  const history = openHistory(join(root, 'sofa.db'));
  t.after(() => {
    history.close();
    rmSync(root, { recursive: true, force: true });
  });
  const runId = randomUUID(),
    executionId = randomUUID();
  history.start({
    runId,
    executionId,
    checkout: root,
    workflow: 'quality',
    request: {},
    config: {},
    specification: null,
  });
  function complete(
    round: number,
    result: Record<string, unknown>,
    passed = true,
  ) {
    const stage = history.beginStage(runId, executionId, 'quality', round);
    const id = randomUUID();
    const check = {
      name: '静默检查',
      passed,
      result,
      stdout: join(root, `${id}.stdout.log`),
      stderr: join(root, `${id}.stderr.log`),
    };
    writeFileSync(check.stdout, '');
    writeFileSync(check.stderr, '');
    history.startCommand({
      id,
      attemptId: stage.attemptId,
      ordinal: 0,
      name: check.name,
      command: 'lint',
      args: [],
      cwd: root,
      stdout: check.stdout,
      stderr: check.stderr,
    });
    history.finishCommand(id, result);
    history.finishStage(stage, {
      status: 'completed',
      result: { passed, checks: [check] },
    });
    return { stage, id, check };
  }
  return { root, history, runId, executionId, complete };
}
function exited(): Record<string, unknown> {
  return {
    status: 'exited',
    pid: 1,
    exitCode: 0,
    signal: null,
    error: null,
    cleanupErrors: [],
    exitObserved: true,
    outputComplete: true,
  };
}
function read(path: string) {
  return object(JSON.parse(readFileSync(path, 'utf8')) as unknown);
}

await test('质量证据原样保存退出观测缺失与输出不完整，不从退出码补造成功', (t) => {
  const f = fixture(t);
  for (const [round, observed] of [false, undefined].entries()) {
    const result = exited();
    if (observed === undefined) delete result.exitObserved;
    else result.exitObserved = observed;
    result.outputComplete = false;
    const { id, check } = f.complete(round, result);
    const evidence = read(f.history.qualityEvidence(f.runId, round));
    assert.equal(evidence.passed, true);
    assert.deepEqual(array(evidence.checks), [{ ...check, id }]);
    assert.equal(
      object(object(array(evidence.checks)[0]).result).exitObserved,
      observed,
    );
  }
});

await test('质量证据只取本轮已完成尝试，失败检查与恢复前的旧记录均可引用', (t) => {
  const f = fixture(t);
  assert.throws(() => f.history.qualityEvidence(f.runId, 0), /已完成/);
  const interrupted = f.history.beginStage(
    f.runId,
    f.executionId,
    'quality',
    0,
  );
  f.history.finishStage(interrupted, {
    status: 'interrupted',
    result: { passed: null, checks: [] },
    error: '技术中断',
  });
  assert.throws(() => f.history.qualityEvidence(f.runId, 0), /已完成/);
  const { stage, id, check } = f.complete(
    0,
    { ...exited(), exitCode: 1 },
    false,
  );
  const path = f.history.qualityEvidence(f.runId, 0);
  const evidence = read(path);
  assert.equal(evidence.attempt, 2);
  assert.equal(evidence.attemptId, stage.attemptId);
  assert.equal(evidence.passed, false);
  assert.deepEqual(array(evidence.checks), [{ ...check, id }]);
  assert.throws(() => f.history.qualityEvidence(randomUUID(), 0), /已完成/);
  const next = f.complete(1, exited());
  const nextPath = f.history.qualityEvidence(f.runId, 1);
  assert.notEqual(nextPath, path);
  assert.equal(read(nextPath).attemptId, next.stage.attemptId);
  assert.deepEqual(read(path), evidence);
});

await test('旧质量记录缺少日志关联时命令 ID 保持未知', (t) => {
  const f = fixture(t);
  const stage = f.history.beginStage(f.runId, f.executionId, 'quality', 0);
  const check = { name: '旧检查', result: exited() };
  f.history.finishStage(stage, {
    status: 'completed',
    result: { passed: true, checks: [check] },
  });
  const evidence = read(f.history.qualityEvidence(f.runId, 0));
  assert.deepEqual(array(evidence.checks), [{ ...check, id: null }]);
});

await test('证据重复引用不改写，缺失时从原记录重建，损坏或链接明确拒绝', (t) => {
  const f = fixture(t);
  f.complete(0, exited());
  const path = f.history.qualityEvidence(f.runId, 0);
  const contents = readFileSync(path, 'utf8');
  const stat = statSync(path);
  assert.equal(stat.mode & 0o777, 0o600);
  assert.equal(f.history.qualityEvidence(f.runId, 0), path);
  assert.equal(statSync(path).ino, stat.ino);
  assert.equal(statSync(path).mtimeMs, stat.mtimeMs);
  rmSync(path);
  assert.equal(f.history.qualityEvidence(f.runId, 0), path);
  assert.equal(readFileSync(path, 'utf8'), contents);
  writeFileSync(path, '{}');
  assert.throws(() => f.history.qualityEvidence(f.runId, 0), /不一致/);
  assert.equal(readFileSync(path, 'utf8'), '{}');
  rmSync(path);
  const other = join(f.root, 'other.json');
  writeFileSync(other, contents);
  symlinkSync(other, path);
  assert.throws(() => f.history.qualityEvidence(f.runId, 0), /ELOOP/);
  assert.equal(readFileSync(other, 'utf8'), contents);
});
