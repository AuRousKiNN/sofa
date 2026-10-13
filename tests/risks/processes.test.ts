import assert from 'node:assert/strict';
import { join } from 'node:path';
import { scenarios, bounded } from '../support/environment.js';
import type { Environment } from '../support/environment.js';
import { openDatabase } from '../../src/modules/storage/index.js';
import { createProcessScope } from '../../src/modules/processes/index.js';

const scenario = scenarios();
function scope(env: Environment) {
  const db = openDatabase({
    path: join(env.state, 'process.db'),
    scope: 'global',
  });
  env.own(() => db.close());
  const scope = createProcessScope({
    database: db,
    runId: 'process-risk',
    graceMs: 30,
    killWaitMs: 1000,
  });
  env.own(async () => {
    assert.equal((await scope.close({ force: true })).cleanupComplete, true);
  });
  return scope;
}
scenario('真实子进程保留输出和非零退出码，范围关闭后拒绝启动', async (env) => {
  const processes = scope(env);
  let output = '';
  const child = await processes.start({
    file: process.execPath,
    args: ['-e', 'console.log("visible-output"); process.exit(7)'],
    cwd: env.repo,
    onStdout: (chunk) => {
      output += chunk.toString();
    },
  });
  const result = await child.wait();
  assert.equal(result.status, 'exited');
  if (result.status === 'exited') {
    assert.equal(result.exitCode, 7);
    assert.equal(result.evidence, 'child-exit-and-pipes-closed');
  }
  assert.match(output, /visible-output/);
  assert.deepEqual(result.errors, []);
  await processes.close();
  await assert.rejects(
    processes.start({ file: process.execPath, cwd: env.repo }),
  );
});
scenario(
  '忽略 TERM 的子进程在取消宽限后升级 KILL，并确认输出关闭',
  async (env) => {
    const processes = scope(env);
    let ready: () => void = () => {};
    const handshake = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const child = await processes.start({
      file: process.execPath,
      cwd: env.repo,
      args: [
        '-e',
        'process.on("SIGTERM",()=>{}); console.log("ready"); setInterval(()=>{},1000)',
      ],
      onStdout: (chunk) => {
        if (chunk.toString().includes('ready')) ready();
      },
    });
    await bounded(handshake, 5000);
    const result = await child.terminate();
    assert.equal(result.status, 'exited');
    if (result.status === 'exited') assert.equal(result.signal, 'SIGKILL');
    assert.equal(result.stopReason, 'requested');
  },
);
scenario(
  '启动与关闭竞争时，已启动的进程由关闭等待且不会逃出范围',
  async (env) => {
    const processes = scope(env);
    const starting = processes.start({
      file: process.execPath,
      cwd: env.repo,
      args: ['-e', 'setInterval(()=>{},1000)'],
    });
    const observed = starting.then(
      (child) => child.wait(),
      (error: unknown) => error,
    );
    const closure = await processes.close({ force: true });
    await observed;
    assert.equal(closure.cleanupComplete, true);
    await assert.rejects(
      processes.start({ file: process.execPath, cwd: env.repo }),
    );
  },
);
