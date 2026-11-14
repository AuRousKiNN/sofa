import {
  accessSync,
  constants,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { guideFile, promptFile } from '../assets/index.js';
import type {
  CommandInput,
  CommandInteraction,
  CommandResult,
} from '../commands/index.js';
import type { AgentSettings, Role } from '../settings/index.js';
import { protect } from './protection.js';
import { activityCollector } from './activity.js';
import type { Activity } from './activity.js';
export type { Activity } from './activity.js';
import type { ProtectionReport } from './protection.js';
import { contracts, object, parseResult, text } from './results.js';
import type { RoleResult } from './results.js';
import { inspectTurns } from './evidence.js';
import type { SessionEvidence, SessionOrigin } from './evidence.js';
import { syncGuides } from './guides.js';
export { safePath } from './protection.js';
export type { RoleResult, RetroResult } from './results.js';
export { validateResult } from './results.js';
export type AgentCommand = (
  input: CommandInput,
  interaction?: CommandInteraction,
) => Promise<{ result: CommandResult; stdout: string }>;
export interface AgentRecord {
  role: Role;
  input: string;
  instructions: string;
  settings: AgentSettings;
  executable: string | null;
  version: string | null;
  threadId: string | null;
  actual: unknown;
  turns: { reply: string; validationError: string | null }[];
  usage: unknown;
  result: RoleResult | null;
  protection: ProtectionReport;
  snapshot: string;
  error: string | null;
  evidence?: SessionEvidence;
}
function executable(): string {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    const candidate = join(directory, 'codex');
    try {
      accessSync(candidate, constants.X_OK);
      return realpathSync(candidate);
    } catch {
      /* 继续查找 PATH */
    }
  }
  throw new Error('PATH 中未找到可执行的 Codex');
}
const duties: Record<Role, string> = {
  retro:
    '只读调查指定原运行的会话，按严重程度提出环境改进建议，保留实际报告与条目引用。只提出建议。',
  scout: '调查并提供可核查依据。业务文件只读。',
  reviewer:
    '对照规格、实际差异和检查结果审查。业务文件只读。approved=false 是正常业务结果。',
  decomposer:
    '根据输入指令直接发布 GitHub 任务 issues，建立父子与原生阻塞关系。',
  planner: '根据输入指令生成并直接发布 GitHub 规格 issue。',
  builder:
    '按规格实施或修复，同时更新相关项目文档；必要范围扩展必须说明原因，说明遗留问题。',
};
/** 角色可在当前设备通过 HOME 解析引用；自定义数据目录也可在 HOME 外。 */
export function agentPath(path: string): string {
  const absolute = resolve(path);
  const local = relative(homedir(), absolute);
  if (!local) return '~';
  if (local === '..' || local.startsWith('../') || isAbsolute(local))
    return absolute;
  return `~/${local}`;
}

function referenceInstructions(
  role: Role,
  subagents: boolean,
  guides: string,
): string {
  const prompt = readFileSync(promptFile(`${role}.md`), 'utf8');
  if (role === 'reviewer')
    return [
      prompt,
      subagents
        ? 'Start the Standards and Spec sub-agents together, then aggregate their reports.'
        : 'Complete the Standards review and then the Spec review in the current thread using the separate briefs.',
      `Bundled smell baseline: ${guides}/smell-baseline.md. Expand ~/ against the current user's home directory when reading SOFA references.`,
    ].join('\n\n');
  if (role === 'retro')
    return [
      '执行以下 retro 和 writing-for-agents skills；两份正文已加载，直接执行。指定会话见输入。',
      prompt,
      readFileSync(guideFile('writing-for-agents.md'), 'utf8'),
    ].join('\n\n');
  if (role !== 'builder') return prompt;
  return [
    prompt,
    `使用 TDD 时读取 ${guides}/tdd.md。设计测试时按需查阅 ${guides}/tests.md，选择测试替身时查阅 ${guides}/mocking.md，设计接口或测试边界时查阅 ${guides}/codebase-design.md。读取 SOFA 引用时，将 ~/ 解析为当前用户的主目录。`,
  ].join('\n\n');
}
function subagentInstructions(role: Role, enabled: boolean): string {
  if (!enabled)
    return '子 agent 能力已关闭，在当前线程完成任务；角色参考资料及项目提示词中的委派步骤均在当前线程执行，不创建或调用子 agent。';
  if (role === 'scout')
    return '可以使用 Codex 原生子 agent，同时调查不同线索或目录。给每个子 agent 一项自包含的只读调查任务，要求返回发现和依据；不显式指定子 agent 的模型或推理强度，沿用 Codex 的配置。等待所有已创建的子 agent 汇报后，再综合结果并返回最终 JSON。子任务失败或无法提供证据时，明确说明调查缺口。如果几次搜索就能解决问题，直接在当前线程完成，无需委派。';
  return '可以按任务需要使用 Codex 原生子 agent；当前角色负责综合委派结果并返回最终报告。具体角色、模型、权限、并发和生命周期由 Codex 配置及运行时管理。';
}
/** 角色调用可继续已有会话；格式纠正共用此会话，保护覆盖本次全部 turn。 */
export async function callAgent(options: {
  checkout: string;
  dataRoot: string;
  role: Role;
  request: string;
  resumeThreadId?: string;
  evidenceThreads?: string[];
  excludedEvidenceThreads?: string[];
  background?: boolean;
  settings: AgentSettings;
  protectedPaths: string[];
  directory: string;
  execute: AgentCommand;
  record: (record: AgentRecord) => void;
  activity: (activity: Activity) => void;
}): Promise<AgentRecord> {
  const subagents = options.settings.subagents ?? true;
  const guides = join(options.dataRoot, 'guides');
  const guideReference = agentPath(guides);
  const instructions = (
    options.role === 'retro'
      ? [
          '你是 SOFA 的 retro。',
          referenceInstructions(options.role, subagents, guideReference),
          '只读调查并提出建议，依据实际可读会话记录，说明取证缺口。',
          ...(subagents ? [] : [subagentInstructions(options.role, false)]),
          contracts.retro,
          options.settings.prompt ?? '',
        ]
      : [
          `你是 SOFA 的 ${options.role}。${duties[options.role]}`,
          referenceInstructions(options.role, subagents, guideReference),
          subagentInstructions(options.role, subagents),
          '生成规格、拆分任务和维护 issue 时以 GitHub issue 为唯一权威来源。目标仓库和 tracker 约定从输入指令、checkout 的 AGENTS.md 及 Git remote 获取；使用已有 GitHub 登录，默认标签 ready-for-agent。GitHub 发布后的核对补齐、issue 关闭与远端交付由外部调度 agent 负责。',
          '不要执行 Git 暂存、提交、推送等操作；提交由宿主完成。保持用户已有改动。',
          `固定保护路径不可修改、删除或在目录中新增。存在冲突请明确报告。\n${options.protectedPaths.length ? options.protectedPaths.map((path) => `- ${path}`).join('\n') : '未配置固定保护路径。'}`,
          `最终回复必须符合此 JSON 结构：${contracts[options.role]}。文件路径相对 checkout。`,
          options.settings.prompt ?? '',
        ]
  ).join('\n');
  const observeActivity = activityCollector(options.activity);
  const snapshot = join(options.directory, 'protected-before.json');
  const record: AgentRecord = {
    role: options.role,
    input: options.request,
    instructions,
    settings: { ...options.settings, subagents },
    executable: null,
    version: null,
    threadId: null,
    actual: null,
    turns: [],
    usage: null,
    result: null,
    protection: { checked: false, violations: [] },
    snapshot,
    error: null,
  };
  const save = () => {
    options.record(record);
    writeFileSync(
      join(options.directory, 'agent.json'),
      JSON.stringify(record, null, 2),
      { mode: 0o600 },
    );
  };
  let verify: (() => ProtectionReport) | undefined;
  try {
    save();
    if (options.role === 'builder' || options.role === 'reviewer')
      syncGuides(guides);
    if (!options.background)
      verify = protect(options.checkout, options.protectedPaths, snapshot);
    record.executable = executable();
    const version = await options.execute({
      command: record.executable,
      args: ['--version'],
      cwd: options.checkout,
      timeoutMs: 10000,
    });
    if (version.result.status !== 'exited' || version.result.exitCode !== 0)
      throw new Error(`Codex 版本查询失败：${version.result.error}`);
    record.version = readFileSync(version.stdout, 'utf8').trim();
    save();
    let send: (message: unknown) => void = () => {},
      end = () => {};
    let nextId = 0,
      buffer = '',
      failure: Error | undefined,
      finished = false;
    const decoder = new StringDecoder('utf8');
    const pending = new Map<
      number,
      { handle: (result: unknown) => void; error?: (error: unknown) => void }
    >();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let turnRecord: AgentRecord['turns'][number] | undefined;
    let reply = '',
      activeTurn: string | null = null;
    const messages = new Map<string, string>();
    function fail(cause: unknown) {
      failure ??= cause instanceof Error ? cause : new Error(String(cause));
      finished = true;
      clearTimeout(timer);
      end();
    }
    function request(
      method: string,
      params: unknown,
      handle: (result: unknown) => void,
      error?: (error: unknown) => void,
    ) {
      const id = ++nextId;
      pending.set(id, { handle, ...(error ? { error } : {}) });
      clearTimeout(timer);
      timer = setTimeout(() => {
        pending.delete(id);
        const timeout = new Error(`${method} 响应超时`);
        if (error) error(timeout);
        else fail(timeout);
      }, 30000);
      send({ id, method, params });
    }
    function turn(prompt: string) {
      reply = '';
      turnRecord = undefined;
      activeTurn = null;
      messages.clear();
      request(
        'turn/start',
        {
          threadId: record.threadId,
          ...(options.settings.fast === undefined
            ? {}
            : { serviceTier: options.settings.fast ? 'fast' : 'default' }),
          input: [{ type: 'text', text: prompt, text_elements: [] }],
          ...(options.settings.reasoningEffort
            ? { effort: options.settings.reasoningEffort }
            : {}),
        },
        (value) => {
          activeTurn = text(object(object(value).turn).id, 'turn.id');
        },
      );
    }
    function investigate() {
      if (!options.evidenceThreads) {
        turn(options.request);
        return;
      }
      const evidence: SessionEvidence = {
        threads: [],
        references: [],
        readableItems: 0,
        gaps: [],
      };
      record.evidence = evidence;
      const excluded = new Set(options.excludedEvidenceThreads);
      if (record.threadId) excluded.add(record.threadId);
      const threads = new Map<string, SessionEvidence['threads'][number]>();
      const remaining: SessionEvidence['threads'] = [];
      function include(threadId: string, origin?: SessionOrigin) {
        if (excluded.has(threadId)) return;
        let thread = threads.get(threadId);
        if (!thread) {
          thread = { threadId, turns: [], origins: [] };
          threads.set(threadId, thread);
          evidence.threads.push(thread);
          remaining.push(thread);
        }
        if (
          origin &&
          !thread.origins.some(
            (known) => JSON.stringify(known) === JSON.stringify(origin),
          )
        )
          thread.origins.push(origin);
      }
      for (const threadId of options.evidenceThreads) include(threadId);
      let childrenUnsupported = false;
      function next() {
        const entry = remaining.shift();
        if (!entry) {
          save();
          turn(
            `${options.request}\n实际读取的 Codex 会话正文与缺口：\n${JSON.stringify(evidence)}`,
          );
          return;
        }
        const thread = entry;
        const { threadId } = thread;
        const readableBefore = evidence.readableItems;
        function completeThread() {
          if (evidence.readableItems === readableBefore)
            evidence.gaps.push(
              `${thread.threadId}：正文不可读，没有可调查的会话条目`,
            );
          save();
          next();
        }
        const cursors = new Set<string>();
        function page(cursor?: string) {
          function unreadable(cause: unknown) {
            const unsupported =
              cause !== null &&
              typeof cause === 'object' &&
              'code' in cause &&
              cause.code === -32601;
            const limitation = unsupported
              ? '能力限制：Codex 缺少 thread/turns/list 读取接口；'
              : '';
            evidence.gaps.push(
              `${thread.threadId}：${limitation}${cursor || thread.turns.length ? `分页中断 cursor=${cursor ?? 'first'}` : '正文不可读'} ${cause instanceof Error ? cause.message : JSON.stringify(cause)}`,
            );
            completeThread();
          }
          request(
            'thread/turns/list',
            {
              threadId,
              itemsView: 'full',
              limit: 100,
              ...(cursor ? { cursor } : {}),
            },
            (value) => {
              try {
                const result = object(value);
                if (!Array.isArray(result.data))
                  throw new Error('字段缺失 turns.data');
                const turns: unknown[] = result.data;
                inspectTurns(
                  evidence,
                  thread.threadId,
                  turns,
                  thread.turns.length,
                  include,
                );
                thread.turns.push(...turns);
                save();
                if (
                  result.nextCursor !== null &&
                  (typeof result.nextCursor !== 'string' || !result.nextCursor)
                )
                  throw new Error(
                    '字段缺失或无效 nextCursor，无法确认分页结束',
                  );
                if (
                  typeof result.nextCursor === 'string' &&
                  result.nextCursor
                ) {
                  if (cursors.has(result.nextCursor))
                    throw new Error('分页游标重复');
                  cursors.add(result.nextCursor);
                  page(result.nextCursor);
                } else {
                  completeThread();
                }
              } catch (cause) {
                unreadable(cause);
              }
            },
            unreadable,
          );
        }
        function children(
          archived: boolean,
          cursor?: string,
          seen = new Set<string>(),
        ) {
          function done() {
            if (!archived && !childrenUnsupported) children(true);
            else page();
          }
          function unavailable(cause: unknown) {
            if (
              cause !== null &&
              typeof cause === 'object' &&
              'code' in cause &&
              cause.code === -32601
            )
              childrenUnsupported = true;
            evidence.gaps.push(
              `${threadId}：${childrenUnsupported ? '能力限制：Codex 缺少 thread/list 子会话枚举接口' : '子会话元数据读取失败'} archived=${archived} cursor=${cursor ?? 'first'} ${cause instanceof Error ? cause.message : JSON.stringify(cause)}`,
            );
            done();
          }
          request(
            'thread/list',
            {
              parentThreadId: threadId,
              sourceKinds: [
                'subAgent',
                'subAgentReview',
                'subAgentCompact',
                'subAgentThreadSpawn',
                'subAgentOther',
              ],
              modelProviders: [],
              archived,
              limit: 100,
              ...(cursor ? { cursor } : {}),
            },
            (value) => {
              try {
                const result = object(value);
                if (!Array.isArray(result.data))
                  throw new Error('字段缺失 threads.data');
                for (const [index, value] of result.data.entries()) {
                  try {
                    const metadata = object(value);
                    const childId = text(metadata.id, 'thread.id');
                    if (metadata.parentThreadId === threadId)
                      include(childId, {
                        kind: 'parentThreadId',
                        parentThreadId: threadId,
                        metadata,
                      });
                    else if (
                      metadata.parentThreadId !== null &&
                      typeof metadata.parentThreadId !== 'string'
                    )
                      throw new Error('字段缺失或无效 parentThreadId');
                  } catch (cause) {
                    evidence.gaps.push(
                      `${threadId}：子会话元数据 archived=${archived} cursor=${cursor ?? 'first'} data[${index}] 无法确认归属 ${String(cause)}`,
                    );
                  }
                }
                if (result.nextCursor === null) done();
                else {
                  const nextCursor = text(result.nextCursor, 'nextCursor');
                  if (seen.has(nextCursor))
                    throw new Error('子会话分页游标重复');
                  seen.add(nextCursor);
                  children(archived, nextCursor, seen);
                }
              } catch (cause) {
                unavailable(cause);
              }
            },
            unavailable,
          );
        }
        if (childrenUnsupported) page();
        else children(false);
      }
      next();
    }
    const readonly =
      options.role === 'scout' ||
      options.role === 'reviewer' ||
      options.role === 'retro' ||
      options.background === true;
    const approvalPolicy = readonly ? 'never' : 'on-request';

    try {
      const execution = await options.execute(
        {
          command: record.executable,
          args: ['app-server', '--listen', 'stdio://'],
          cwd: options.checkout,
        },
        {
          start(write, close) {
            send = (message) => write(`${JSON.stringify(message)}\n`);
            end = close;
            request(
              'initialize',
              {
                clientInfo: { name: 'sofa', title: 'SOFA', version: '0.0.0' },
                ...(readonly
                  ? { capabilities: { experimentalApi: true } }
                  : {}),
              },
              () => {
                send({ method: 'initialized', params: {} });
                request(
                  options.resumeThreadId ? 'thread/resume' : 'thread/start',
                  {
                    ...(options.resumeThreadId
                      ? { threadId: options.resumeThreadId, excludeTurns: true }
                      : {}),
                    cwd: options.checkout,
                    config: {
                      'agents.enabled': subagents,
                      ...(readonly
                        ? {
                            'permissions.sofa-readonly': {
                              filesystem: { ':root': 'read' },
                              network: { enabled: true },
                            },
                          }
                        : { 'sandbox_workspace_write.network_access': true }),
                      ...(options.settings.fast
                        ? { 'features.fast_mode': true }
                        : {}),
                    },
                    ...(options.settings.fast === undefined
                      ? {}
                      : {
                          serviceTier: options.settings.fast
                            ? 'fast'
                            : 'default',
                        }),
                    approvalPolicy,
                    ...(!readonly ? { approvalsReviewer: 'auto_review' } : {}),
                    ...(readonly
                      ? { permissions: 'sofa-readonly' }
                      : {
                          sandbox: 'workspace-write',
                        }),
                    developerInstructions: instructions,
                    ...(options.settings.model
                      ? { model: options.settings.model }
                      : {}),
                  },
                  (value) => {
                    const actual = object(value);
                    record.threadId = text(
                      object(actual.thread).id,
                      'thread.id',
                    );
                    if (
                      options.resumeThreadId &&
                      record.threadId !== options.resumeThreadId
                    )
                      throw new Error('Codex 未恢复请求的会话');
                    const sandbox = object(actual.sandbox);
                    if (
                      sandbox.type !==
                        (readonly ? 'readOnly' : 'workspaceWrite') ||
                      sandbox.networkAccess !== true ||
                      actual.approvalPolicy !== approvalPolicy ||
                      (!readonly && actual.approvalsReviewer !== 'auto_review')
                    )
                      throw new Error('Codex 未采用请求的权限设置');
                    record.actual = {
                      model: actual.model,
                      modelProvider: actual.modelProvider,
                      reasoningEffort:
                        options.settings.reasoningEffort ??
                        actual.reasoningEffort,
                      sandbox: actual.sandbox,
                      approvalPolicy: actual.approvalPolicy,
                      approvalsReviewer: actual.approvalsReviewer,
                      cwd: actual.cwd,
                    };
                    save();
                    investigate();
                  },
                );
              },
            );
          },
          output(data) {
            if (finished) return;
            try {
              buffer += decoder.write(data);
              if (buffer.length > 16 * 1024 * 1024)
                throw new Error('协议消息超出 16 MiB');
              let newline;
              while ((newline = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, newline);
                buffer = buffer.slice(newline + 1);
                if (!line.trim()) continue;
                const raw: unknown = JSON.parse(line),
                  message = object(raw);
                if ('id' in message && 'method' in message) {
                  send({
                    id: message.id,
                    error: {
                      code: -32601,
                      message: 'SOFA 不提供交互式审批或用户输入',
                    },
                  });
                  throw new Error(`Codex 请求交互：${String(message.method)}`);
                }
                if (typeof message.id === 'number') {
                  const handler = pending.get(message.id);
                  if (!handler) continue;
                  pending.delete(message.id);
                  clearTimeout(timer);
                  if (message.error) {
                    if (handler.error) handler.error(message.error);
                    else
                      throw new Error(
                        `Codex 协议错误：${JSON.stringify(message.error)}`,
                      );
                  } else handler.handle(message.result);
                  continue;
                }
                observeActivity(message.method, message.params);
                if (
                  !message.params ||
                  typeof message.params !== 'object' ||
                  Array.isArray(message.params)
                )
                  continue;
                const params = object(message.params ?? {});
                if (params.threadId !== record.threadId) continue;
                if (message.method === 'thread/tokenUsage/updated')
                  record.usage = params.tokenUsage ?? null;
                if (message.method === 'item/completed') {
                  if (
                    !params.item ||
                    typeof params.item !== 'object' ||
                    Array.isArray(params.item)
                  )
                    continue;
                  const item = object(params.item);
                  if (
                    item.type === 'agentMessage' &&
                    (activeTurn === null || params.turnId === activeTurn)
                  ) {
                    const id = text(item.id, 'item.id');
                    if (typeof item.text === 'string')
                      messages.set(id, item.text);
                    reply = [...messages.values()].at(-1) ?? '';
                    if (!turnRecord) {
                      turnRecord = { reply, validationError: null };
                      record.turns.push(turnRecord);
                    } else turnRecord.reply = reply;
                    save();
                  }
                }
                if (message.method === 'turn/completed') {
                  const completed = object(params.turn);
                  if (activeTurn !== null && completed.id !== activeTurn)
                    continue;
                  const attempt = turnRecord ?? {
                    reply,
                    validationError: null,
                  };
                  if (!turnRecord) record.turns.push(attempt);
                  if (completed.status !== 'completed')
                    throw new Error(
                      `Codex turn 未完成：${JSON.stringify(completed)}`,
                    );
                  try {
                    record.result = parseResult(options.role, reply);
                  } catch (cause) {
                    attempt.validationError = String(cause);
                  }
                  save();
                  if (record.result) {
                    finished = true;
                    end();
                  } else if (record.turns.length < 3)
                    turn(
                      `只纠正最终输出格式，不要继续修改文件。校验错误：${attempt.validationError}\n要求：${contracts[options.role]}`,
                    );
                  else
                    throw new Error(
                      `格式纠正额度耗尽：${attempt.validationError}`,
                    );
                }
              }
            } catch (cause) {
              fail(cause);
            }
          },
          closed(result) {
            clearTimeout(timer);
            if (!finished)
              failure ??= new Error(
                `Codex 进程提前结束：${result.error ?? result.exitCode}`,
              );
          },
        },
      );
      if (failure) throw failure;
      if (
        execution.result.status !== 'exited' ||
        execution.result.exitCode !== 0 ||
        execution.result.cleanupErrors.length
      )
        throw new Error(
          `Codex 子进程失败：${execution.result.error ?? execution.result.signal ?? execution.result.exitCode}`,
        );
      if (!record.result) throw new Error('Codex 未返回完整结果');
    } finally {
      clearTimeout(timer);
    }
  } catch (cause) {
    record.error = String(cause);
  } finally {
    if (verify) {
      try {
        record.protection = verify();
      } catch (cause) {
        record.error = [record.error, `保护核查失败：${String(cause)}`]
          .filter(Boolean)
          .join('；');
      }
    }
    if (record.protection.violations.length)
      record.error = [record.error, '发现固定保护清单违规']
        .filter(Boolean)
        .join('；');
    save();
  }
  return record;
}
