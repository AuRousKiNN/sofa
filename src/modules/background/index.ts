import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  openHistoryReader,
  openBackgroundStore,
  canClaimBackgroundRole,
  errorDetails,
} from '../history/index.js';
import type { HistoryReader } from '../history/index.js';
import type { AgentSettings, Role } from '../settings/index.js';
import { createCommandScope } from '../commands/index.js';
import { callAgent } from '../agents/index.js';
import type { AgentRecord } from '../agents/index.js';

type Run = NonNullable<ReturnType<HistoryReader['detail']>>;
/** 请求只负责认领和脱离启动；执行者持有独立命令作用域。 */
export async function requestBackgroundRole(options: {
  dataRoot: string;
  runId: string;
  role: Role;
  worker: string;
  settings(run: Run): AgentSettings;
}) {
  const store = openBackgroundStore(
    options.dataRoot,
    options.runId,
    options.role,
  );
  const existing = store.view();
  if (!canClaimBackgroundRole(existing.status)) return existing;
  const claim = store.claim((run) => ({ ...options.settings(run) }));
  if (!claim) return store.view();
  const { state } = claim;
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          ...process.execArgv,
          fileURLToPath(
            new URL(
              `./supervisor.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`,
              import.meta.url,
            ),
          ),
          options.worker,
          options.dataRoot,
          options.runId,
          options.role,
          state.claimId,
        ],
        {
          detached: true,
          stdio: ['ignore', 'ignore', 'ignore', claim.fd],
          cwd: options.dataRoot,
        },
      );
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
  } catch (cause) {
    store.fail(state.claimId, `后台启动失败：${errorDetails(cause)}`);
  } finally {
    claim.close();
  }
  return store.view();
}
/** 一次性只读后台角色；不取得 checkout 锁，也不执行保护恢复。 */
export async function executeBackgroundRole(options: {
  dataRoot: string;
  runId: string;
  role: Role;
  claimId: string;
  settings(value: unknown): AgentSettings;
  prepare(run: Run): {
    request: string;
    evidenceThreads: string[];
    excludedEvidenceThreads?: string[];
  };
  result(
    record: AgentRecord,
    run: Run,
  ): { result: Record<string, unknown>; evidence: unknown };
}) {
  const history = openHistoryReader(join(options.dataRoot, 'sofa.db'));
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error('后台执行收到中断信号'));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const scope = createCommandScope(controller.signal);
  let scopeClosed = false;
  try {
    const store = openBackgroundStore(
      options.dataRoot,
      options.runId,
      options.role,
    );
    const state = store.view();
    if (
      state.report ||
      state.state?.claimId !== options.claimId ||
      state.state.status !== 'claimed' ||
      !store.owns(options.claimId, 3)
    )
      return;
    try {
      const run = history.detail(options.runId);
      if (!run) throw new Error(`运行不存在：${options.runId}`);
      const directory = store.directory();
      if (!directory) throw new Error('后台目录不可用');
      const prepared = options.prepare(run);
      const record = await callAgent({
        checkout: run.checkout,
        role: options.role,
        ...prepared,
        settings: options.settings(state.state.settings),
        protectedPaths: [],
        background: true,
        directory,
        async execute(input, interaction) {
          const prefix = join(directory, randomUUID());
          const stdout = `${prefix}.stdout.log`,
            stderr = `${prefix}.stderr.log`;
          const result = await scope.execute(
            input,
            { stdout, stderr },
            interaction,
          );
          return { result, stdout };
        },
        record() {},
        activity() {},
      });
      if (record.error || !record.result)
        throw new Error(record.error ?? '后台角色未返回结果');
      const errors = await scope.close();
      scopeClosed = true;
      if (errors.length)
        throw new Error(`后台命令收尾失败：${errors.join('；')}`);
      controller.signal.throwIfAborted();
      const completed = options.result(record, run);
      store.complete(options.claimId, completed.result, completed.evidence);
    } catch (cause) {
      store.fail(options.claimId, errorDetails(cause));
    }
  } finally {
    if (!scopeClosed) await scope.close();
    history.close();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
