import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { environment } from './runs-cli-support.js';
import { roleRuntimeSource } from './fixtures/role-runtime.js';

export function roleEnvironment(t: TestContext) {
  const env = environment(t);
  const source = fileURLToPath(new URL('../workflows/', import.meta.url));
  for (const path of [
    join(env.directory, '.sofa/workflow'),
    join(env.main, '.sofa/workflows'),
  ]) {
    for (const entry of [
      'scout.ts',
      'prompt.ts',
      'plan.ts',
      'decompose.ts',
      'plan-decompose.ts',
      'build.ts',
      'common',
      'prompts',
    ])
      cpSync(join(source, entry), join(path, entry), { recursive: true });
  }
  const bin = join(env.directory, 'bin');
  mkdirSync(bin);
  const versionPath = join(env.directory, 'version'),
    planPath = join(env.directory, 'plan.json'),
    statePath = join(env.directory, 'state.json');
  writeFileSync(versionPath, '0.test');
  writeFileSync(planPath, '[]');
  writeFileSync(statePath, '[]');
  writeFileSync(
    join(bin, 'codex'),
    `#!${process.execPath}\nconst versionPath=${JSON.stringify(versionPath)}, planPath=${JSON.stringify(planPath)}, statePath=${JSON.stringify(statePath)};\n${roleRuntimeSource}`,
    { mode: 0o755 },
  );
  env.env.PATH = bin + ':' + (env.env.PATH ?? '');
  env.ok(
    [
      'config',
      'set',
      '--project',
      'agents',
      JSON.stringify(
        Object.fromEntries(
          [
            'scout',
            'builder',
            'reviewer',
            'decomposer',
            'planner',
            'documenter',
          ].map((role) => [
            role,
            {
              model: 'test-model',
              thinking: 'high',
              subagents: { enabled: false },
            },
          ]),
        ),
      ),
    ],
    env.main,
  );
  env.ok(
    ['config', 'set', '--project', 'codex.shutdown_grace_s', '1'],
    env.main,
  );
  function plan(steps: readonly unknown[]) {
    writeFileSync(planPath, JSON.stringify(steps));
    writeFileSync(statePath, '[]');
    rmSync(statePath + '.ready', { force: true });
  }
  function state(): unknown[] {
    const parsed: unknown = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.ok(Array.isArray(parsed));
    return parsed;
  }
  type Running = ReturnType<typeof env.start>;
  async function waitFor(predicate: () => boolean, running: Running) {
    const deadline = Date.now() + 15_000;
    while (!predicate() && Date.now() < deadline) await delay(20);
    assert.ok(predicate(), running.output() + '\n' + running.errors());
  }
  async function ready(running: Running) {
    await waitFor(() => existsSync(statePath + '.ready'), running);
  }
  async function bounded(running: Running) {
    const timer = setTimeout(() => running.child.kill('SIGKILL'), 15_000);
    try {
      return await running.result;
    } finally {
      clearTimeout(timer);
    }
  }
  return { ...env, plan, state, ready, waitFor, bounded };
}
export function roleStep(
  role: 'scout' | 'builder' | 'reviewer' | 'decomposer' | 'planner',
  changes: Record<string, unknown> = {},
) {
  const extra =
    role === 'planner'
      ? { specPath: 'specs/search/spec.md', commitMessage: '形成搜索规格' }
      : role === 'scout'
        ? { findings: [] }
        : role === 'builder'
          ? { commitMessage: '完成改动' }
          : role === 'reviewer'
            ? {
                approved: false,
                findings: [],
                blocking: [],
                requiredVerification: [],
              }
            : {
                outcome: 'ready',
                ticketSetPath: 'specs/spec.tickets/ticket-set.md',
                commitMessage: '定义任务',
              };
  return {
    role,
    output: {
      status: 'success',
      summary: '角色执行完成',
      artifacts: [{ path: '$report' }],
      handoff: '保存实际依据',
      ...extra,
    },
    ...changes,
  };
}
