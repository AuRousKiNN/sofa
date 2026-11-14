import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  requestBackgroundRole,
  executeBackgroundRole,
} from '../background/index.js';
import {
  openHistoryReader,
  openRunCompletionStore,
  reportFileName,
} from '../history/index.js';
import type { HistoryReader, BackgroundView } from '../history/index.js';
import { InputError } from '../settings/index.js';
import { validateResult } from '../agents/index.js';

type Run = NonNullable<ReturnType<HistoryReader['detail']>>;
const referenceSchema = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  itemId: z.string().min(1),
});
const evidenceSchema = z.object({
  coverage: z.enum(['complete', 'partial', 'unreadable']).optional(),
  materials: z
    .array(
      z.object({
        stage: z.string(),
        round: z.number().int().nonnegative(),
        attemptId: z.string().min(1),
        kind: z.enum(['attempt', 'stdout', 'stderr']),
        locator: z.string().min(1),
        path: z.string().optional(),
        commandId: z.string().optional(),
      }),
    )
    .optional(),
  threads: z.array(
    z.object({
      threadId: z.string().min(1),
      origins: z
        .array(
          z.discriminatedUnion('kind', [
            z.object({
              kind: z.literal('spawnAgent'),
              parentThreadId: z.string().min(1),
              turnId: z.string().min(1),
              itemId: z.string().min(1),
            }),
            z.object({
              kind: z.literal('parentThreadId'),
              parentThreadId: z.string().min(1),
              metadata: z.record(z.string(), z.unknown()),
            }),
          ]),
        )
        .optional(),
      attempts: z.array(
        z.object({
          stage: z.string(),
          round: z.number().int().nonnegative(),
          attemptId: z.string().min(1),
        }),
      ),
    }),
  ),
  contents: z.array(
    z.object({ threadId: z.string().min(1), turns: z.array(z.unknown()) }),
  ),
  references: z.array(referenceSchema),
  gaps: z.array(z.string()),
});
const settingsSchema = z.object({
  model: z.string().min(1).optional(),
  reasoningEffort: z
    .enum(['minimal', 'low', 'medium', 'high', 'xhigh'])
    .optional(),
  fast: z.boolean().optional(),
  subagents: z.boolean().optional(),
  promptFile: z.string().optional(),
  prompt: z.string().optional(),
});
function settings(value: unknown) {
  const parsed = settingsSchema.parse(value);
  if (parsed.promptFile && parsed.prompt === undefined)
    throw new InputError('原运行缺少 retro 提示词快照');
  // Zod 的可选字段类型包含 undefined；JSON 快照只保存实际存在的字段。
  return { ...parsed } as import('../settings/index.js').AgentSettings;
}
function eligible(run: Run) {
  if (
    run.workflow !== 'build' ||
    run.status !== 'completed' ||
    !['passed', 'failed'].includes(run.acceptance) ||
    run.error ||
    run.executions.at(-1)?.status !== 'completed' ||
    JSON.stringify(run.executions.at(-1)?.cleanupErrors) !== '[]'
  )
    throw new InputError(
      '仅已成功收尾且实现验收通过或业务修复轮次耗尽的 build 可请求 retro',
    );
}
function confirmHostCompletion(dataRoot: string, run: Run) {
  if (
    !openRunCompletionStore(dataRoot, run.id).completed(
      run.executions.at(-1)?.id ?? '',
    )
  )
    throw new InputError(
      '原运行缺少成功收尾记录，无法确认 retro 执行资格；不能仅凭数据库 completed 状态启动复盘',
    );
}
function readRun(dataRoot: string, runId: string) {
  if (!existsSync(join(dataRoot, 'sofa.db')))
    throw new InputError(`运行不存在：${runId}`);
  const history = openHistoryReader(join(dataRoot, 'sofa.db'));
  try {
    const run = history.detail(runId);
    if (!run) throw new InputError(`运行不存在：${runId}`);
    return run;
  } finally {
    history.close();
  }
}
function sessionReferences(run: Run) {
  const threads = new Map<
    string,
    { stage: string; round: number; attemptId: string }[]
  >();
  const gaps: string[] = [];
  for (const stage of run.stages)
    for (const attempt of stage.attempts) {
      const value = attempt.result;
      if (!value || typeof value !== 'object' || !('role' in value)) continue;
      if (
        !('threadId' in value) ||
        typeof value.threadId !== 'string' ||
        !value.threadId
      ) {
        gaps.push(`${attempt.id}：未记录线程 ID`);
        continue;
      }
      const entries = threads.get(value.threadId) ?? [];
      entries.push({
        stage: stage.key,
        round: stage.round,
        attemptId: attempt.id,
      });
      threads.set(value.threadId, entries);
    }
  if (!threads.size) gaps.push('原运行没有可读取的线程 ID');
  return {
    threads: [...threads].map(([threadId, attempts]) => ({
      threadId,
      attempts,
    })),
    gaps,
  };
}
function sources(run: Run, dataRoot: string) {
  const { threads, gaps } = sessionReferences(run);
  const materials: NonNullable<z.infer<typeof evidenceSchema>['materials']> =
    [];
  const history = openHistoryReader(join(dataRoot, 'sofa.db'));
  try {
    for (const stage of run.stages)
      for (const attempt of stage.attempts) {
        const identity = {
          stage: stage.key,
          round: stage.round,
          attemptId: attempt.id,
        };
        if (attempt.result !== null)
          materials.push({
            ...identity,
            kind: 'attempt',
            locator: `sofa show ${run.id} --json → stages[${stage.id}].attempts[${attempt.id}].result`,
          });
        for (const command of attempt.commands)
          for (const stream of ['stdout', 'stderr'] as const) {
            try {
              history.readLog(run.id, {
                command: command.id,
                stream,
                offset: 0,
                limit: 1,
              });
              materials.push({
                ...identity,
                kind: stream,
                commandId: command.id,
                path: command[stream],
                locator: `sofa logs ${run.id} --command ${command.id} --stream ${stream}`,
              });
            } catch (cause) {
              gaps.push(
                `${attempt.id}/${command.id}/${stream}：SOFA 材料不可读 ${String(cause)}`,
              );
            }
          }
      }
  } finally {
    history.close();
  }
  return { threads, materials, gaps };
}
export function retroView(view: BackgroundView) {
  if (!view.report) return view;
  try {
    evidenceSchema.parse(view.report.evidence);
    return {
      ...view,
      report: {
        ...view.report,
        result: validateResult('retro', view.report.result),
      },
    };
  } catch (cause) {
    throw new Error(
      `无法读取后台角色工件：${view.report.runId}/retro/${reportFileName}`,
      { cause },
    );
  }
}
export async function requestRetro(options: {
  dataRoot: string;
  runId: string;
  worker: string;
}) {
  const run = readRun(options.dataRoot, options.runId);
  eligible(run);
  return retroView(
    await requestBackgroundRole({
      ...options,
      role: 'retro',
      settings(current) {
        eligible(current);
        const config = current.executions[0]?.config;
        if (
          !config ||
          typeof config !== 'object' ||
          !('roles' in config) ||
          !config.roles ||
          typeof config.roles !== 'object' ||
          !('retro' in config.roles)
        )
          throw new InputError(
            '原运行缺少已校验的 retro 配置快照；不能使用当前工作区配置，请创建新 build',
          );
        const snapshot = settings(config.roles.retro);
        confirmHostCompletion(options.dataRoot, current);
        return snapshot;
      },
    }),
  );
}
export function executeRetro(options: {
  dataRoot: string;
  runId: string;
  claimId: string;
}) {
  return executeBackgroundRole({
    ...options,
    role: 'retro',
    settings,
    prepare(run) {
      eligible(run);
      confirmHostCompletion(options.dataRoot, run);
      const { threads } = sessionReferences(run);
      return {
        request: [
          '复盘 SOFA 原运行。',
          '',
          `runId: ${run.id}`,
          `业务结果: ${run.acceptance}`,
          '',
          '原始 Codex session ID:',
          ...(threads.length
            ? threads.map(({ threadId }) => `- ${threadId}`)
            : ['- 无']),
        ].join('\n'),
      };
    },
    result(record, run) {
      const result = validateResult('retro', record.result);
      const known = sources(run, options.dataRoot);
      return {
        result: { ...result },
        evidence: {
          ...known,
          // 正文、引用与覆盖由 retro 自行调查并写入 Markdown；宿主仅保存交接信息。
          contents: [],
          references: [],
        },
      };
    },
  });
}
