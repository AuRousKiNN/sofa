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
function sources(run: Run, dataRoot: string) {
  const threads = new Map<
    string,
    { stage: string; round: number; attemptId: string }[]
  >();
  const gaps: string[] = [];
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
  } finally {
    history.close();
  }
  if (!threads.size) gaps.push('原运行没有可读取的线程 ID');
  return {
    threads: [...threads].map(([threadId, attempts]) => ({
      threadId,
      attempts,
    })),
    materials,
    gaps,
  };
}
function excludedThreads(run: Run, dataRoot: string) {
  const history = openHistoryReader(join(dataRoot, 'sofa.db'));
  try {
    return history
      .list(run.checkout)
      .filter((other) => other.id !== run.id)
      .flatMap(
        (other) =>
          history.detail(other.id)?.stages.flatMap((stage) =>
            stage.attempts.flatMap((attempt) => {
              const result = attempt.result;
              return result &&
                typeof result === 'object' &&
                'threadId' in result &&
                typeof result.threadId === 'string'
                ? [result.threadId]
                : [];
            }),
          ) ?? [],
      );
  } finally {
    history.close();
  }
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
      const evidence = sources(run, options.dataRoot);
      return {
        evidenceThreads: evidence.threads.map((thread) => thread.threadId),
        excludedEvidenceThreads: excludedThreads(run, options.dataRoot),
        request: [
          `复盘原运行 runId：${run.id}。checkout：${run.checkout}。业务结果：${run.acceptance}。`,
          `所属会话、阶段尝试及已知缺口：${JSON.stringify(evidence)}`,
          `SOFA 证据入口：${join(options.dataRoot, 'runs', run.id)}；可使用 sofa show ${run.id} 和 sofa logs ${run.id}。`,
          '只读调查输入指定的原运行会话及已确认归属的后代；origins 保存父子元数据或成功 spawnAgent 条目依据，通信、等待、活动提示和 fork 关系本身不能证明归属。排除本次 retro 自己和同工作区其他运行。后代通过归属链关联原运行，不推断其阶段尝试。建议按严重程度排序，保留 threadId / turnId / itemId 引用。',
          '复用线程只保留线程级归属，不能将条目猜测分配给某次尝试。只根据实际可读正文及合法事件标记提出发现；reasoning 的空 summary/content 不提供正文依据，contextCompaction 本身是无需正文的合法事件。字段缺失、读取失败和分页中断均限制覆盖，禁止将部分材料描述为完整调查。没有任何可调查的会话条目时仍输出取证缺口报告，findings 可以为空。SOFA 材料以清单中实际可读的尝试记录和日志定位，不猜测文件路径。',
        ].join('\n'),
      };
    },
    result(record, run) {
      const result = validateResult('retro', record.result);
      const evidence = record.evidence ?? {
        threads: [],
        references: [],
        readableItems: 0,
        gaps: ['没有会话读取结果'],
      };
      const known = sources(run, options.dataRoot);
      const references = evidence.references;
      const gaps = [...known.gaps, ...evidence.gaps];
      const coverage =
        evidence.readableItems === 0
          ? 'unreadable'
          : gaps.length
            ? 'partial'
            : 'complete';
      return {
        result: { ...result },
        evidence: {
          ...known,
          threads: evidence.threads.map((thread) => ({
            threadId: thread.threadId,
            attempts:
              known.threads.find((entry) => entry.threadId === thread.threadId)
                ?.attempts ?? [],
            origins: thread.origins,
          })),
          coverage,
          contents: evidence.threads.map(({ threadId, turns }) => ({
            threadId,
            turns,
          })),
          references,
          gaps,
        },
      };
    },
  });
}
