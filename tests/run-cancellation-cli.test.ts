import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { inspectProcess } from '../src/modules/processes/index.js';
import { git } from './project-support.js';
import { environment } from './runs-cli-support.js';

type Environment = ReturnType<typeof environment>;
type Running = ReturnType<Environment['start']>;
async function waitFor(predicate: () => boolean, running: Running) {
  const deadline = Date.now() + 15_000;
  while (!predicate() && Date.now() < deadline) await delay(20);
  assert.ok(predicate(), running.output() + '\n' + running.errors());
}
async function bounded(running: Running) {
  const timeout = setTimeout(() => running.child.kill('SIGKILL'), 15_000);
  try {
    return await running.result;
  } finally {
    clearTimeout(timeout);
  }
}
function interrupt(running: Running, signal: 'SIGINT' | 'SIGTERM' = 'SIGINT') {
  assert.ok(running.child.kill(signal));
}
function command(env: Environment, code: string) {
  env.configure(env.main, code);
}
function gate(env: Environment) {
  const marker = join(env.directory, 'ready');
  const release = join(env.directory, 'release');
  return {
    marker,
    release,
    code: `const fs=require('node:fs'); console.log('检查现场'); fs.writeFileSync('保留改动.txt','现场'); fs.writeFileSync(${JSON.stringify(marker)}, String(process.pid)); const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(timer);},20);`,
  };
}
function completed(env: Environment, id: string, status: string) {
  const details = env.details(id);
  assert.equal(details.run.status, status);
  assert.deepEqual(
    details.events.map((event) => event.status),
    ['running', status],
  );
  assert.equal(
    details.processes.filter((record) => record.kind === 'host').length,
    1,
  );
  assert.ok(
    details.processes
      .filter((record) => record.kind !== 'host')
      .every((record) => record.endedAt !== null),
  );
  assert.deepEqual(env.occupancies(), []);
  return details;
}

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  await test(`3.4 检查中的 ${signal} 传播取消、保存独立事实并以 ${signal === 'SIGINT' ? 130 : 143} 收尾退出`, async (t) => {
    const env = environment(t);
    const gates = gate(env);
    command(env, gates.code);
    const running = env.start('取消检查');
    try {
      await waitFor(() => existsSync(gates.marker), running);
      interrupt(running, signal);
      const result = await bounded(running);
      assert.equal(result.signal, null, result.stderr);
      assert.equal(
        result.status,
        signal === 'SIGINT' ? 130 : 143,
        result.stderr,
      );
      assert.match(result.stderr, new RegExp(`收到 ${signal}`));
      const details = completed(env, '取消检查', 'cancelled');
      assert.deepEqual(
        details.phases.map((phase) => phase.status),
        ['success', 'cancelled'],
      );
      assert.equal(details.checks[0]?.check.status, 'cancelled');
      assert.equal(details.checks[0]?.check.signal, 'SIGTERM');
      assert.equal(details.checks[0]?.check.exitCode, null);
      assert.equal(details.contexts[0]?.snapshot.cancelGraceMs, 1000);
      assert.match(env.ok(['runs', 'logs', '取消检查']), /检查现场/);
      assert.equal(
        readFileSync(join(env.main, '保留改动.txt'), 'utf8'),
        '现场',
      );
    } finally {
      writeFileSync(gates.release, 'finish');
      await bounded(running);
    }
  });

await test('3.4 新工作树准备中的 Ctrl+C 保存命令、保留分支和现场，不启动检查', async (t) => {
  const env = environment(t);
  const gates = gate(env);
  env.ok(
    [
      'config',
      'set',
      '--project',
      'workspace.prepare',
      JSON.stringify([[process.execPath, '-e', gates.code]]),
    ],
    env.main,
  );
  const target = join(env.directory, '取消树');
  const head = git(env.main, 'rev-parse', 'HEAD');
  const running = env.start('取消准备', [
    '请求',
    '--new-worktree',
    '--base',
    head,
    '--branch',
    '取消分支',
    '--worktree-dir',
    target,
  ]);
  try {
    await waitFor(() => existsSync(gates.marker), running);
    interrupt(running);
    const result = await bounded(running);
    assert.equal(result.status, 130, result.stderr);
    assert.equal(result.signal, null);
    const details = completed(env, '取消准备', 'cancelled');
    assert.deepEqual(details.phases, []);
    assert.deepEqual(details.checks, []);
    assert.equal(details.run.workspacePath, target);
    assert.ok(
      details.workspaceCommands.some((record) =>
        JSON.stringify(record.details).includes('aborted'),
      ),
    );
    assert.equal(readFileSync(join(target, '保留改动.txt'), 'utf8'), '现场');
    assert.equal(git(target, 'branch', '--show-current'), '取消分支');
    assert.equal(git(target, 'rev-parse', 'HEAD'), head);
    assert.match(env.ok(['runs', 'logs', '取消准备']), /检查现场/);
  } finally {
    writeFileSync(gates.release, 'finish');
    await bounded(running);
  }
});

for (const twice of [false, true])
  await test(`3.4 忽略 TERM 的命令${twice ? '第二次中断立即' : '宽限届满自动'}升级 KILL，等待真实退出`, async (t) => {
    const env = environment(t);
    const gates = gate(env);
    const term = join(env.directory, 'term');
    const grace = twice ? 60_000 : 300;
    command(
      env,
      `process.on('SIGTERM',()=>require('node:fs').writeFileSync(${JSON.stringify(term)},'term')); ${gates.code}`,
    );
    const running = env.start('升级', [
      '请求',
      '--cancel-grace-ms',
      String(grace),
    ]);
    try {
      await waitFor(() => existsSync(gates.marker), running);
      interrupt(running);
      await waitFor(() => existsSync(term), running);
      if (twice) {
        assert.equal(env.details('升级').run.status, 'running');
        assert.equal(env.occupancies().length, 2);
        interrupt(running);
      }
      const result = await bounded(running);
      assert.equal(result.status, 130, result.stderr);
      assert.equal(result.signal, null);
      if (twice) assert.match(result.stderr, /立即升级终止/);
      const details = completed(env, '升级', 'cancelled');
      assert.equal(details.checks[0]?.check.signal, 'SIGKILL');
      assert.equal(details.contexts[0]?.snapshot.cancelGraceMs, grace);
      assert.match(result.stdout, new RegExp(`取消宽限：${grace}ms`));
    } finally {
      writeFileSync(gates.release, 'finish');
      await bounded(running);
    }
  });

await test('3.4 已完成检查与取消相遇保留 passed 检查，阶段和运行仍可取消', async (t) => {
  const env = environment(t);
  const marker = join(env.directory, 'checked');
  const path = join(env.main, '.sofa/workflows/quality.ts');
  writeFileSync(
    path,
    `export default async function run(ctx) { await ctx.phase({name:'quality',kind:'code',owner:'host',description:'检查后等待取消'}, async phase => { const result=await phase.checks(); if(!result.passed) throw new Error('检查失败'); (await import('node:fs')).writeFileSync(${JSON.stringify(marker)},'passed'); await new Promise((resolve,reject)=>{const timer=setInterval(()=>{},1000);ctx.signal.addEventListener('abort',()=>{clearInterval(timer);reject(ctx.signal.reason);},{once:true});}); }); return ctx.finish(); }`,
  );
  const running = env.start('完成检查相遇', ['请求'], 'project:quality');
  try {
    await waitFor(() => existsSync(marker), running);
    assert.equal(env.details('完成检查相遇').checks[0]?.check.status, 'passed');
    interrupt(running);
    const result = await bounded(running);
    assert.equal(result.status, 130, result.stderr);
    const details = completed(env, '完成检查相遇', 'cancelled');
    assert.equal(details.checks[0]?.check.status, 'passed');
    assert.equal(details.phases[0]?.status, 'cancelled');
  } finally {
    if (running.child.exitCode === null) running.child.kill('SIGINT');
    await bounded(running);
  }
});

await test('3.4 finish 已核验时晚到的 Ctrl+C 保留完成结果与退出码 0', async (t) => {
  const env = environment(t);
  const marker = join(env.directory, 'sealed'),
    release = join(env.directory, 'release');
  writeFileSync(
    join(env.main, '.sofa/workflows/quality.ts'),
    `export default async function run(ctx) { await ctx.phase({name:'quality',kind:'code',owner:'host',description:'执行实际检查'},async phase=>{const result=await phase.checks();if(!result.passed)throw new Error('检查失败');}); const result=await ctx.finish(); const fs=await import('node:fs'); fs.writeFileSync(${JSON.stringify(marker)},'sealed'); await new Promise(resolve=>{const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);resolve();}},20);}); return result; }`,
  );
  const running = env.start('完成相遇', ['请求'], 'project:quality');
  try {
    await waitFor(() => existsSync(marker), running);
    interrupt(running);
    await waitFor(() => running.errors().includes('收到 SIGINT'), running);
    writeFileSync(release, 'finish');
    const result = await bounded(running);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.signal, null);
    const details = completed(env, '完成相遇', 'success');
    assert.equal(details.phases[0]?.status, 'success');
    assert.equal(details.checks[0]?.check.status, 'passed');
    assert.deepEqual(details.diagnostics, []);
  } finally {
    writeFileSync(release, 'finish');
    await bounded(running);
  }
});

await test('3.4 退出未知时 CLI 有界退出，保存已知事实、独立错误和占用，后续运行只报告冲突', async (t) => {
  const env = environment(t);
  const gates = gate(env);
  const changed = join(env.directory, 'changed'),
    change = join(env.directory, 'change');
  command(
    env,
    `const fs=require('node:fs'); fs.writeFileSync(${JSON.stringify(gates.marker)},String(process.pid)); const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(change)})){process.title='sofa_cli_changed_identity'; fs.writeFileSync(${JSON.stringify(changed)},'changed');clearInterval(timer);}},20);setInterval(()=>{},1000);`,
  );
  const running = env.start('退出未知', ['请求', '--cancel-grace-ms', '0']);
  let pid = 0;
  try {
    await waitFor(() => existsSync(gates.marker), running);
    await waitFor(
      () =>
        env
          .details('退出未知')
          .processes.some((record) => record.kind === 'quality:test'),
      running,
    );
    const record = env
      .details('退出未知')
      .processes.find((record) => record.kind === 'quality:test');
    assert.ok(record?.startMarker);
    pid = record.pid;
    const identity = {
      pid: record.pid,
      startMarker: record.startMarker,
      command: record.command,
    };
    writeFileSync(change, 'change');
    await waitFor(() => existsSync(changed), running);
    interrupt(running);
    const result = await bounded(running);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.signal, null);
    assert.match(result.stdout, /最终结果未提交/);
    assert.match(result.stderr, /exit-unconfirmed|退出未确认/);
    const before = env.details('退出未知');
    assert.equal(before.run.status, 'running');
    assert.equal(before.events.length, 1);
    assert.equal(before.phases[1]?.status, 'cancelled');
    assert.equal(
      before.checks[0]?.check.processResult &&
        JSON.stringify(before.checks[0].check.processResult).includes(
          'unknown',
        ),
      true,
    );
    assert.ok(before.diagnostics.some((record) => record.kind === 'failure'));
    assert.ok(before.diagnostics.some((record) => record.kind === 'cleanup'));
    const occupied = env.occupancies();
    assert.equal(occupied.length, 2);
    assert.equal(env.run('新运行').status, 2);
    assert.deepEqual(env.occupancies(), occupied);
    assert.deepEqual(env.details('退出未知'), before);
    process.kill(-pid, 'SIGKILL');
    await waitFor(() => inspectProcess(identity).status === 'exited', running);
    pid = 0;
  } finally {
    if (pid > 0) process.kill(-pid, 'SIGKILL');
    await bounded(running);
  }
});

for (const fault of ['write', 'release', 'commit'])
  await test(`3.4 CLI 结束事务 ${fault} 失败整体回滚，保留成功检查及占用`, async (t) => {
    const env = environment(t);
    const gates = gate(env);
    command(env, gates.code);
    const fixture =
      fault === 'commit'
        ? fileURLToPath(
            new URL('./fixtures/cli-commit-failure.ts', import.meta.url),
          )
        : undefined;
    const running = env.start('回滚', ['请求'], 'global:quality', fixture);
    const db = env.database();
    let injected = false;
    try {
      await waitFor(() => existsSync(gates.marker), running);
      const occupied = env.occupancies();
      if (fault !== 'commit') {
        db.db.run(
          fault === 'write'
            ? sql`CREATE TRIGGER reject_finish BEFORE UPDATE ON runs WHEN NEW.status <> 'running' BEGIN SELECT RAISE(ABORT, '最终结果写入失败'); END`
            : sql`CREATE TRIGGER reject_finish BEFORE DELETE ON resource_occupancies BEGIN SELECT RAISE(ABORT, '占用释放失败'); END`,
        );
        injected = true;
      }
      writeFileSync(gates.release, 'finish');
      const result = await bounded(running);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.signal, null);
      assert.match(result.stdout, /最终结果未提交/);
      assert.match(result.stderr, /收尾错误/);
      if (injected) {
        db.db.run(sql`DROP TRIGGER reject_finish`);
        injected = false;
      }
      const details = env.details('回滚');
      assert.equal(details.run.status, 'running');
      assert.equal(details.run.endedAt, null);
      assert.deepEqual(
        details.events.map((event) => event.kind),
        ['started'],
      );
      assert.equal(details.checks[0]?.check.status, 'passed');
      assert.deepEqual(
        details.phases.map((phase) => phase.status),
        ['success', 'success'],
      );
      assert.deepEqual(env.occupancies(), occupied);
      assert.ok(
        details.diagnostics.some(
          (record) => record.location === 'finish-transaction',
        ),
      );
      if (fault === 'commit')
        assert.match(JSON.stringify(details.diagnostics), /FOREIGN KEY/);
    } finally {
      writeFileSync(gates.release, 'finish');
      await bounded(running);
      if (injected) db.db.run(sql`DROP TRIGGER reject_finish`);
      db.close();
    }
  });

await test('3.4 实际检查启动后登记失败，CLI 保留原始错误并确认终止后释放占用', async (t) => {
  const env = environment(t);
  const marker = join(env.directory, 'before-check'),
    release = join(env.directory, 'release');
  writeFileSync(
    join(env.main, '.sofa/workflows/quality.ts'),
    `export default async function run(ctx) { const fs=await import('node:fs'); fs.writeFileSync(${JSON.stringify(marker)},'ready'); await new Promise(resolve=>{const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);resolve();}},20);}); await ctx.phase({name:'quality',kind:'code',owner:'host',description:'测试登记失败'},async phase=>phase.checks());return ctx.finish(); }`,
  );
  command(env, "console.log('实际命令启动');setInterval(()=>{},1000);");
  const running = env.start('登记失败', ['请求'], 'project:quality');
  const db = env.database();
  let injected = false;
  try {
    await waitFor(() => existsSync(marker), running);
    db.db.run(
      sql`CREATE TRIGGER reject_child BEFORE INSERT ON processes WHEN NEW.kind = 'quality:test' BEGIN SELECT RAISE(ABORT, '实际启动后登记失败'); END`,
    );
    injected = true;
    writeFileSync(release, 'finish');
    const result = await bounded(running);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.signal, null);
    db.db.run(sql`DROP TRIGGER reject_child`);
    injected = false;
    const details = completed(env, '登记失败', 'fail');
    assert.match(JSON.stringify(details.diagnostics), /实际启动后登记失败/);
    assert.equal(details.checks[0]?.check.status, 'evidence-failed');
    assert.match(
      JSON.stringify(details.checks[0]?.check.processResult),
      /child-exit-and-group-empty/,
    );
    assert.equal(details.checks[0]?.check.processRecordId, null);
  } finally {
    writeFileSync(release, 'finish');
    await bounded(running);
    if (injected) db.db.run(sql`DROP TRIGGER reject_child`);
    db.close();
  }
});

await test('3.4 同 ID 并发拒绝；取消后顺序复用隔离阶段、进程与占用归属', async (t) => {
  const env = environment(t);
  const gates = gate(env);
  command(env, gates.code);
  const first = env.start('复用取消');
  try {
    await waitFor(() => existsSync(gates.marker), first);
    const before = env.details('复用取消');
    const occupancies = env.occupancies();
    const refused = env.run('复用取消');
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /unfinished/);
    const afterRefusal = env.details('复用取消');
    assert.deepEqual(afterRefusal.run, before.run);
    assert.deepEqual(afterRefusal.phases, before.phases);
    assert.deepEqual(afterRefusal.checks, before.checks);
    assert.deepEqual(afterRefusal.events, before.events);
    assert.deepEqual(env.occupancies(), occupancies);
    interrupt(first);
    assert.equal((await bounded(first)).status, 130);
    const previous = env.details('复用取消');
    writeFileSync(gates.release, 'finish');
    const next = env.start('复用取消');
    const result = await bounded(next);
    assert.equal(result.status, 0, result.stderr);
    const after = env.details('复用取消');
    assert.equal(after.run.status, 'success');
    assert.notEqual(after.run.hostProcessId, previous.run.hostProcessId);
    assert.deepEqual(after.phases.slice(0, 2), previous.phases);
    assert.deepEqual(after.checks.slice(0, 1), previous.checks);
    assert.deepEqual(
      after.events.map((event) => event.status),
      ['running', 'cancelled', 'running', 'success'],
    );
    assert.deepEqual(env.occupancies(), []);
  } finally {
    writeFileSync(gates.release, 'finish');
    await bounded(first);
  }
});

await test('3.4 硬崩溃只保留已知记录，新运行拒绝并不核查或接管遗留占用', async (t) => {
  const env = environment(t);
  const marker = join(env.directory, 'admitted');
  writeFileSync(
    join(env.main, '.sofa/workflows/quality.ts'),
    `export default async function run(ctx) { await ctx.phase({name:'wait',kind:'engineer',owner:'host',description:'等待硬崩溃'},async()=>{(await import('node:fs')).writeFileSync(${JSON.stringify(marker)},'ready');await new Promise(()=>{setInterval(()=>{},1000);});}); return ctx.finish(); }`,
  );
  const running = env.start('硬崩溃', ['请求'], 'project:quality');
  try {
    await waitFor(() => existsSync(marker), running);
    const before = env.details('硬崩溃'),
      occupied = env.occupancies();
    assert.ok(running.child.kill('SIGKILL'));
    const result = await bounded(running);
    assert.equal(result.signal, 'SIGKILL');
    assert.equal(result.status, null);
    assert.deepEqual(env.details('硬崩溃'), before);
    assert.equal(env.run('拒绝接管').status, 2);
    assert.deepEqual(env.occupancies(), occupied);
    assert.deepEqual(env.details('硬崩溃'), before);
  } finally {
    if (running.child.exitCode === null && running.child.signalCode === null)
      running.child.kill('SIGKILL');
    await bounded(running);
  }
});

await test('3.4 宽限参数范围拒绝、0 和 60000 接受，帮助不执行运行', (t) => {
  const env = environment(t);
  for (const value of ['-1', '60001', '1.5', 'NaN', ''])
    assert.equal(
      env.run('无效宽限', ['请求', '--cancel-grace-ms', value]).status,
      2,
    );
  assert.deepEqual(env.records(), []);
  assert.match(
    env.ok(['run', 'global:quality', '--help']),
    /--cancel-grace-ms/,
  );
  for (const value of ['0', '60000']) {
    assert.equal(
      env.run(`宽限${value}`, ['请求', '--cancel-grace-ms', value]).status,
      0,
    );
    assert.equal(
      env.details(`宽限${value}`).contexts[0]?.snapshot.cancelGraceMs,
      Number(value),
    );
  }
});

await test('3.4 准入前的 Ctrl+C 保留中断原因，以 130 退出且不创建运行或占用', async (t) => {
  const env = environment(t);
  const marker = join(env.directory, 'parsing'),
    release = join(env.directory, 'release');
  writeFileSync(
    join(env.main, '.sofa/workflows/quality.ts'),
    `export async function workspaceAccess() { const fs=await import('node:fs');fs.writeFileSync(${JSON.stringify(marker)},'ready');await new Promise(resolve=>{const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);resolve();}},20);});return 'write'; } export default async function run(){throw new Error('不得启动');}`,
  );
  const running = env.start('准入前取消', ['请求'], 'project:quality');
  try {
    await waitFor(() => existsSync(marker), running);
    interrupt(running);
    await waitFor(() => running.errors().includes('收到 SIGINT'), running);
    writeFileSync(release, 'finish');
    const result = await bounded(running);
    assert.equal(result.status, 130, result.stderr);
    assert.equal(result.signal, null);
    assert.match(result.stderr, /准入前已取消/);
    assert.deepEqual(env.records(), []);
    assert.deepEqual(env.occupancies(), []);
  } finally {
    writeFileSync(release, 'finish');
    await bounded(running);
  }
});
