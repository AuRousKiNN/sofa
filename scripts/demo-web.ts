import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { openHistory, errorDetails } from '../src/modules/history/index.js';
import type { History } from '../src/modules/history/index.js';
import { createCommandScope } from '../src/modules/commands/index.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const demoRoot = join(root, '.sofa-demo');
const demoHome = join(demoRoot, 'home');
const dataRoot = join(demoHome, '.sofa');
const databasePath = join(dataRoot, 'sofa.db');
const config = {
  simulated: true,
  description: '仅用于动态 UI 演示，不调用真实模型',
  agentDurationMs: 60_000,
};
const notification = z.object({
  phase: z.enum(['started', 'completed']),
  role: z.enum(['builder', 'reviewer']),
  step: z.number().int().min(1).max(6),
  startedAt: z.iso.datetime(),
});
type DemoRole = 'builder' | 'reviewer' | 'planner' | 'scout';

function checkout(name: string) {
  const path = join(demoRoot, 'checkouts', name);
  mkdirSync(path, { recursive: true });
  return path;
}
function agentRecord(role: DemoRole, attemptId: string, completedSteps = 0) {
  return {
    simulated: true,
    role,
    input: `# 动态 UI 演示\n\n执行模拟 ${role}。实际等待一分钟，期间每十秒产生一次活动。\n\n- 不访问模型或网络\n- 不改动业务文件\n- token 数值为明确构造的演示数据`,
    instructions: `你是模拟 ${role}。\n\n只输出演示进度，不执行实际业务操作。`,
    settings: { model: `mock-${role}`, reasoningEffort: 'medium' },
    actual: {
      model: `mock-${role}`,
      reasoningEffort: 'medium',
      simulated: true,
    },
    threadId: `mock-thread-${attemptId}`,
    executable: process.execPath,
    version: 'sofa-ui-demo',
    turns:
      completedSteps === 6
        ? [{ reply: '模拟任务完成；未调用真实模型。', validationError: null }]
        : [],
    usage: completedSteps
      ? {
          simulated: true,
          total: {
            inputTokens: completedSteps * 100,
            cachedInputTokens: completedSteps * 20,
            outputTokens: completedSteps * 25,
            reasoningOutputTokens: completedSteps * 5,
            totalTokens: completedSteps * 125,
          },
        }
      : null,
    result:
      completedSteps === 6
        ? role === 'reviewer'
          ? {
              role,
              summary: '模拟审查完成',
              approved: true,
              standards: {
                report: '模拟规范检查通过，未发现规范问题。',
                summary: '模拟规范检查通过',
                findings: [],
              },
              spec: {
                report: '模拟需求检查通过，未发现规格偏差。',
                summary: '模拟需求检查通过',
                findings: [],
              },
            }
          : {
              role,
              summary: '模拟任务完成',
              commitMessage: '演示：无业务改动',
              files: [],
              scopeExtensions: [],
              remainingIssues: [],
            }
        : null,
    protection: { checked: false, violations: [] },
    error: null,
  };
}
function activity(
  history: History,
  attemptId: string,
  role: DemoRole,
  step: number,
  phase: 'started' | 'completed',
  startedAt: string,
) {
  const observedAt = new Date().toISOString();
  history.recordEvent(attemptId, {
    identity: `${attemptId}/${step}/${phase}`,
    kind: 'tool',
    visible: phase === 'completed',
    data: {
      kind: 'tool',
      phase,
      threadId: `mock-thread-${attemptId}`,
      turnId: 'mock-turn-1',
      itemId: `wait-${step}`,
      name: 'demo.wait',
      status: phase === 'completed' ? 'completed' : 'inProgress',
      observedAt,
      startedAt,
      completedAt: phase === 'completed' ? observedAt : null,
      inputSummary: `${role} 等待片段 ${step}/6`,
      resultSummary:
        phase === 'completed' ? `模拟进度 ${step}/6；无业务副作用` : null,
      details: {
        simulated: true,
        arguments: { role, step, operation: 'wait' },
        durationMs: Date.parse(observedAt) - Date.parse(startedAt),
      },
    },
  });
}
function finish(
  history: History,
  runId: string,
  executionId: string,
  error: string | null = null,
) {
  history.finish({
    runId,
    executionId,
    status: error ? 'interrupted' : 'completed',
    result: { simulated: true },
    error,
    cleanupErrors: [],
  });
}
function seed() {
  const history = openHistory(databasePath);
  try {
    for (let i = 1; i <= 12; i++) {
      const runId = `demo-history-${String(i).padStart(2, '0')}`;
      if (history.detail(runId)) continue;
      let executionId = randomUUID();
      const workflow =
        i === 7 || i === 11
          ? 'build'
          : (['plan', 'scout', 'quality', 'build'][(i - 1) % 4] ?? 'build');
      history.start({
        runId,
        executionId,
        checkout: checkout(i % 2 ? 'sample-app' : 'sample-library'),
        workflow,
        request: {
          version: 2,
          text: `演示记录 ${i}：${workflow}${i === 11 ? '（中断后恢复）' : i === 7 ? '（模拟中断）' : i === 12 ? '（验收失败）' : ''}`,
        },
        specification: null,
        config,
      });
      if (workflow === 'quality') {
        const stage = history.beginStage(runId, executionId, 'quality', 0);
        history.finishStage(stage, {
          status: 'completed',
          result: { simulated: true, passed: true, checks: [] },
        });
        finish(history, runId, executionId);
        continue;
      }
      const roles: DemoRole[] =
        workflow === 'plan'
          ? ['planner']
          : workflow === 'scout'
            ? ['scout']
            : ['builder', 'reviewer'];
      for (const role of roles) {
        let stage = history.beginStage(runId, executionId, role, 0);
        let result = agentRecord(role, stage.attemptId, 6);
        activity(
          history,
          stage.attemptId,
          role,
          1,
          'completed',
          new Date().toISOString(),
        );
        if (role === roles[0] && (i === 7 || i === 11)) {
          history.finishStage(stage, {
            status: 'interrupted',
            result,
            error: '模拟中断，用于检查历史失败尝试',
          });
          finish(history, runId, executionId, '模拟中断');
          if (i === 7) break;
          executionId = randomUUID();
          history.resume({ runId, executionId, config });
          stage = history.beginStage(runId, executionId, role, 0);
          result = agentRecord(role, stage.attemptId, 6);
          activity(
            history,
            stage.attemptId,
            role,
            2,
            'completed',
            new Date().toISOString(),
          );
        }
        history.finishStage(stage, { status: 'completed', result });
      }
      if (i === 7) continue;
      if (workflow === 'build') {
        const acceptance = i === 12 ? 'failed' : 'passed';
        const stage = history.beginStage(runId, executionId, 'acceptance', 0);
        history.finishStage(
          stage,
          { status: 'completed', result: { acceptance } },
          acceptance,
        );
      }
      finish(history, runId, executionId);
    }
    console.log(
      JSON.stringify({
        databasePath,
        records: history.page({ page: 1, pageSize: 100 }).total,
      }),
    );
  } finally {
    history.close();
  }
}

async function run(signal: AbortSignal) {
  const history = openHistory(databasePath);
  const scope = createCommandScope(signal);
  const runId = `demo-live-${randomUUID()}`,
    executionId = randomUUID();
  const cwd = checkout('live-workflow');
  const directory = join(dataRoot, 'runs', runId);
  let active: ReturnType<History['beginStage']> | undefined;
  let latest: unknown = null;
  let started = false;
  try {
    mkdirSync(directory, { recursive: true });
    history.start({
      runId,
      executionId,
      checkout: cwd,
      workflow: 'demo-two-agents',
      request: {
        version: 2,
        text: '动态演示：builder 等待 60 秒 → 三项空操作检查 → reviewer 等待 60 秒',
      },
      specification: null,
      config,
    });
    started = true;
    writeFileSync(
      join(demoRoot, 'latest-run.json'),
      JSON.stringify({ runId, databasePath }, null, 2),
    );
    console.log(JSON.stringify({ runId, databasePath, expectedSeconds: 126 }));
    async function command(
      name: string,
      args: string[],
      ordinal: number,
      output?: (data: Buffer) => void,
    ) {
      if (!active) throw new Error('模拟命令缺少阶段');
      const id = randomUUID(),
        logs = {
          stdout: join(directory, `${id}.stdout.log`),
          stderr: join(directory, `${id}.stderr.log`),
        };
      history.startCommand({
        id,
        attemptId: active.attemptId,
        ordinal,
        name,
        command: process.execPath,
        args,
        cwd,
        ...logs,
      });
      const result = await scope.execute(
        { command: process.execPath, args, cwd },
        logs,
        output ? { start() {}, output, closed() {} } : undefined,
      );
      history.finishCommand(id, result);
      if (
        result.status !== 'exited' ||
        result.exitCode !== 0 ||
        result.cleanupErrors.length
      )
        throw new Error(
          `模拟命令失败：${errorDetails(result.error ?? result)}`,
        );
      return result;
    }
    for (const role of ['builder', 'reviewer'] as const) {
      signal.throwIfAborted();
      active = history.beginStage(runId, executionId, role, 0);
      const attemptId = active.attemptId;
      latest = agentRecord(role, attemptId);
      history.recordAttempt(attemptId, latest);
      const decoder = new StringDecoder('utf8');
      let buffer = '';
      console.log(`${role} 开始：真实等待 60 秒`);
      await command(
        `模拟 ${role}（60 秒）`,
        [join(root, 'scripts/fixtures/demo-agent.ts'), role],
        0,
        (data) => {
          buffer += decoder.write(data);
          let newline: number;
          while ((newline = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            const event = notification.parse(JSON.parse(line) as unknown);
            if (event.role !== role) throw new Error('模拟角色通知不匹配');
            activity(
              history,
              attemptId,
              role,
              event.step,
              event.phase,
              event.startedAt,
            );
            if (event.phase === 'completed') {
              latest = agentRecord(role, attemptId, event.step);
              history.recordAttempt(attemptId, latest);
              console.log(`${role} ${event.step}/6`);
            }
          }
        },
      );
      history.finishStage(active, { status: 'completed', result: latest });
      active = undefined;
      if (role === 'builder') {
        active = history.beginStage(runId, executionId, 'quality', 0);
        const checks = [];
        latest = { simulated: true, passed: null, checks: [] };
        history.recordAttempt(active.attemptId, latest);
        for (const [ordinal, name] of [
          '空操作测试 A',
          '空操作测试 B',
          '空操作测试 C',
        ].entries()) {
          console.log(name);
          const args = [
            '-e',
            `console.log(${JSON.stringify(name + ' 开始（无业务操作）')});setTimeout(() => { console.log('PASS'); }, 2000);`,
          ];
          const result = await command(name, args, ordinal);
          checks.push({
            name,
            command: { command: process.execPath, args, cwd },
            result,
          });
          latest = { simulated: true, passed: null, checks };
          history.recordAttempt(active.attemptId, latest);
        }
        latest = { simulated: true, passed: true, checks };
        history.finishStage(active, { status: 'completed', result: latest });
        active = undefined;
      }
    }
    active = history.beginStage(runId, executionId, 'acceptance', 0);
    history.finishStage(
      active,
      {
        status: 'completed',
        result: { acceptance: 'passed', simulated: true },
      },
      'passed',
    );
    active = undefined;
    finish(history, runId, executionId);
    console.log(`演示完成：${runId}`);
  } catch (cause) {
    if (active)
      history.finishStage(active, {
        status: 'interrupted',
        result: latest,
        error: errorDetails(cause),
      });
    if (started) finish(history, runId, executionId, errorDetails(cause));
    throw cause;
  } finally {
    await scope.close();
    history.close();
  }
}

async function serve(signal: AbortSignal) {
  // 独立 HOME 只传给演示 CLI 子进程；使用正式构建的同一只读服务和静态资源。
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [join(root, 'dist/main.js'), 'web', '--port', '4318'],
      { cwd: root, env: { ...process.env, HOME: demoHome }, stdio: 'inherit' },
    );
    const stop = () => {
      child.kill('SIGTERM');
    };
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    child.once('error', reject);
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted || code === 0) resolve();
      else reject(new Error(`演示服务退出：${code}`));
    });
  });
}
async function main() {
  const mode = process.argv[2] ?? 'serve';
  if (!['seed', 'serve', 'run'].includes(mode))
    throw new Error('使用 seed、serve 或 run');
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('演示已取消'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    seed();
    if (mode === 'run') await run(controller.signal);
    if (mode === 'serve') await serve(controller.signal);
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
main().catch((cause) => {
  console.error(errorDetails(cause));
  process.exitCode = 1;
});
