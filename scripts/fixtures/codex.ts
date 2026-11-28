import { createInterface } from 'node:readline';
import {
  appendFileSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

interface Step {
  role: string;
  threadError?: string;
  threadId?: string;
  approvalsReviewer?: string;
  networkAccess?: boolean;
  output?: unknown;
  usage?: unknown;
  replies?: unknown[];
  writes?: Record<string, string>;
  fail?: boolean;
  failAfterReply?: boolean;
  exitAfterReply?: boolean;
  expectedHeadMessage?: string;
  notifications?: { method: string; params: Record<string, unknown> }[];
  waitForFile?: string;
  deferredNotifications?: { method: string; params: Record<string, unknown> }[];
  evidencePages?: Record<
    string,
    Record<string, { result?: unknown; error?: unknown }>
  >;
  evidenceChildren?: Record<
    string,
    Record<string, { result?: unknown; error?: unknown }>
  >;
}
interface CodexMessageParams {
  itemsView?: string;
  cursor?: string;
  parentThreadId?: string;
  archived?: boolean;
  sourceKinds?: string[];
  modelProviders?: string[];
  capabilities?: { experimentalApi?: boolean };
  serviceTier?: string;
  threadId?: string;
  config?: Record<string, unknown>;
  developerInstructions?: string;
  sandbox?: string;
  permissions?: string;
  approvalPolicy?: string;
  approvalsReviewer?: string;
  input?: { text: string }[];
}

interface CodexMessage {
  id?: number;
  method: string;
  params: CodexMessageParams;
  rawParams: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    isRecord(value) &&
    Object.values(value).every((item) => typeof item === 'string')
  );
}

function isNotificationList(
  value: unknown,
): value is { method: string; params: Record<string, unknown> }[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        isRecord(item) &&
        typeof item.method === 'string' &&
        isRecord(item.params),
    )
  );
}

function isEvidenceMap(
  value: unknown,
): value is Record<
  string,
  Record<string, { result?: unknown; error?: unknown }>
> {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (pages) =>
        isRecord(pages) && Object.values(pages).every((page) => isRecord(page)),
    )
  );
}

function isStep(value: unknown): value is Step {
  if (!isRecord(value) || typeof value.role !== 'string') return false;
  if (
    value.threadError !== undefined &&
    typeof value.threadError !== 'string'
  ) {
    return false;
  }
  if (value.threadId !== undefined && typeof value.threadId !== 'string') {
    return false;
  }
  if (
    value.approvalsReviewer !== undefined &&
    typeof value.approvalsReviewer !== 'string'
  ) {
    return false;
  }
  if (
    value.networkAccess !== undefined &&
    typeof value.networkAccess !== 'boolean'
  ) {
    return false;
  }
  if (value.replies !== undefined && !Array.isArray(value.replies)) {
    return false;
  }
  if (value.writes !== undefined && !isStringRecord(value.writes)) {
    return false;
  }
  if (value.fail !== undefined && typeof value.fail !== 'boolean') return false;
  if (
    value.failAfterReply !== undefined &&
    typeof value.failAfterReply !== 'boolean'
  ) {
    return false;
  }
  if (
    value.exitAfterReply !== undefined &&
    typeof value.exitAfterReply !== 'boolean'
  ) {
    return false;
  }
  if (
    value.expectedHeadMessage !== undefined &&
    typeof value.expectedHeadMessage !== 'string'
  ) {
    return false;
  }
  if (
    value.notifications !== undefined &&
    !isNotificationList(value.notifications)
  ) {
    return false;
  }
  if (
    value.waitForFile !== undefined &&
    typeof value.waitForFile !== 'string'
  ) {
    return false;
  }
  if (
    value.deferredNotifications !== undefined &&
    !isNotificationList(value.deferredNotifications)
  ) {
    return false;
  }
  if (
    value.evidencePages !== undefined &&
    !isEvidenceMap(value.evidencePages)
  ) {
    return false;
  }
  if (
    value.evidenceChildren !== undefined &&
    !isEvidenceMap(value.evidenceChildren)
  ) {
    return false;
  }
  return true;
}

function parseSteps(raw: string): Step[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every(isStep)) {
    throw new Error('SOFA_FIXTURE 必须为有效的 Step 数组');
  }
  return parsed;
}

function parseMessageParams(value: unknown): CodexMessageParams {
  if (!isRecord(value)) return {};
  const params: CodexMessageParams = {};
  if (typeof value.itemsView === 'string') params.itemsView = value.itemsView;
  if (typeof value.cursor === 'string') params.cursor = value.cursor;
  if (typeof value.parentThreadId === 'string') {
    params.parentThreadId = value.parentThreadId;
  }
  if (typeof value.archived === 'boolean') params.archived = value.archived;
  if (isStringArray(value.sourceKinds)) params.sourceKinds = value.sourceKinds;
  if (isStringArray(value.modelProviders)) {
    params.modelProviders = value.modelProviders;
  }
  if (isRecord(value.capabilities)) {
    params.capabilities = {
      ...(typeof value.capabilities.experimentalApi === 'boolean'
        ? { experimentalApi: value.capabilities.experimentalApi }
        : {}),
    };
  }
  if (typeof value.serviceTier === 'string') {
    params.serviceTier = value.serviceTier;
  }
  if (typeof value.threadId === 'string') params.threadId = value.threadId;
  if (isRecord(value.config)) {
    params.config = Object.fromEntries(Object.entries(value.config));
  }
  if (typeof value.developerInstructions === 'string') {
    params.developerInstructions = value.developerInstructions;
  }
  if (typeof value.sandbox === 'string') params.sandbox = value.sandbox;
  if (typeof value.permissions === 'string') {
    params.permissions = value.permissions;
  }
  if (typeof value.approvalPolicy === 'string') {
    params.approvalPolicy = value.approvalPolicy;
  }
  if (typeof value.approvalsReviewer === 'string') {
    params.approvalsReviewer = value.approvalsReviewer;
  }
  if (Array.isArray(value.input)) {
    const items: { text: string }[] = [];
    for (const item of value.input) {
      if (isRecord(item) && typeof item.text === 'string') {
        items.push({ text: item.text });
      }
    }
    params.input = items;
  }
  return params;
}

function parseCodexMessage(line: string): CodexMessage {
  const parsed: unknown = JSON.parse(line);
  if (!isRecord(parsed) || typeof parsed.method !== 'string') {
    throw new Error('Codex 夹具收到无效的 JSON-RPC 消息');
  }
  return {
    ...(typeof parsed.id === 'number' ? { id: parsed.id } : {}),
    method: parsed.method,
    params: parseMessageParams(parsed.params),
    rawParams: isRecord(parsed.params)
      ? Object.fromEntries(Object.entries(parsed.params))
      : {},
  };
}

// 夹具文件由集成测试生成；生产输入校验由真实 CLI 执行。
const steps = parseSteps(readFileSync(process.env.SOFA_FIXTURE ?? '', 'utf8'));
if (process.argv.includes('--version')) {
  console.log('codex fixture');
  process.exit(0);
}
let step: Step | undefined;
let role = '';
let threadId = 'thread';
let turn = 0;
let experimentalApi = false;
function send(value: unknown) {
  console.log(JSON.stringify(value));
}
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  const message = parseCodexMessage(line);
  if (message.method === 'initialize') {
    experimentalApi = message.params.capabilities?.experimentalApi === true;
    send({ id: message.id, result: {} });
  }
  if (['thread/start', 'thread/resume'].includes(message.method)) {
    if (message.params.permissions && !experimentalApi)
      throw new Error('权限配置需要 experimentalApi');
    role =
      /你是 SOFA 的 (\w+)/.exec(
        message.params.developerInstructions ?? '',
      )?.[1] ?? '';
    step = steps.shift();
    threadId = step?.threadId ?? 'thread';
    if (
      message.method === 'thread/resume' &&
      message.params.threadId !== threadId
    )
      throw new Error('恢复了错误的会话');
    writeFileSync(process.env.SOFA_FIXTURE ?? '', JSON.stringify(steps));
    if (!step || step.role !== role)
      throw new Error(`意外角色 ${role}，预期 ${step?.role}`);
    appendFileSync(
      process.env.SOFA_TRACE ?? '',
      JSON.stringify({
        role,
        pid: process.pid,
        parentPid: process.ppid,
        method: message.method,
        threadId: message.params.threadId,
        instructions: message.params.developerInstructions,
        config: message.params.config,
        serviceTier: message.params.serviceTier,
        sandbox: message.params.sandbox,
        permissions: message.params.permissions,
        approvalPolicy: message.params.approvalPolicy,
        approvalsReviewer: message.params.approvalsReviewer,
      }) + '\n',
    );
    if (step.threadError) {
      send({
        id: message.id,
        error: { code: -32602, message: step.threadError },
      });
      return;
    }
    send({
      id: message.id,
      result: {
        thread: { id: threadId },
        sandbox: {
          type:
            message.params.sandbox === 'read-only' ||
            message.params.permissions === 'sofa-readonly'
              ? 'readOnly'
              : 'workspaceWrite',
          networkAccess:
            step.networkAccess ??
            (message.params.permissions === 'sofa-readonly' ||
              message.params.config?.[
                'sandbox_workspace_write.network_access'
              ] === true),
        },
        approvalPolicy: message.params.approvalPolicy,
        approvalsReviewer:
          step.approvalsReviewer ?? message.params.approvalsReviewer ?? 'user',
      },
    });
  }
  if (message.method === 'thread/list') {
    appendFileSync(
      process.env.SOFA_TRACE ?? '',
      JSON.stringify({
        role,
        method: message.method,
        ...message.rawParams,
      }) + '\n',
    );
    if (
      !experimentalApi ||
      !message.params.parentThreadId ||
      !message.params.sourceKinds?.includes('subAgentThreadSpawn') ||
      message.params.modelProviders?.length !== 0
    )
      throw new Error(
        '后代查询必须启用实验能力并指定父线程、子 agent 来源及全部 provider',
      );
    const page =
      step?.evidenceChildren?.[message.params.parentThreadId]?.[
        `${message.params.archived ? 'archived' : 'active'}:${message.params.cursor ?? 'first'}`
      ];
    send({
      id: message.id,
      ...(page ?? { result: { data: [], nextCursor: null } }),
    });
  }
  if (message.method === 'thread/turns/list') {
    appendFileSync(
      process.env.SOFA_TRACE ?? '',
      JSON.stringify({
        role,
        method: message.method,
        ...message.rawParams,
      }) + '\n',
    );
    if (message.params.itemsView !== 'full') {
      send({
        id: message.id,
        error: { code: -32602, message: '必须使用 itemsView: full' },
      });
      return;
    }
    if (step?.evidencePages) {
      const page =
        step.evidencePages[message.params.threadId ?? '']?.[
          message.params.cursor ?? 'first'
        ];
      send({
        id: message.id,
        ...(page ?? { error: { code: -32602, message: '未知线程或游标' } }),
      });
      return;
    }
    send({
      id: message.id,
      result: {
        data: [
          {
            id: 'source-turn',
            items: [
              {
                id: 'source-item',
                type: 'agentMessage',
                text: '机械性错误没有检查接线',
              },
            ],
          },
        ],
        nextCursor: null,
      },
    });
  }
  if (message.method === 'turn/start') {
    if (!step) throw new Error('缺少夹具步骤');
    turn++;
    const id = String(turn);
    appendFileSync(
      process.env.SOFA_TRACE ?? '',
      JSON.stringify({
        role,
        input: message.params.input,
        serviceTier: message.params.serviceTier,
      }) + '\n',
    );
    if (turn === 1) {
      for (const [path, content] of Object.entries(step.writes ?? {}))
        writeFileSync(resolve(path), content);
      if (step.expectedHeadMessage) {
        const actual = execFileSync('git', ['log', '-1', '--format=%s'], {
          encoding: 'utf8',
        }).trim();
        if (actual !== step.expectedHeadMessage)
          throw new Error(`提交顺序错误：${actual}`);
      }
    }
    if (step.fail) {
      process.exitCode = 7;
      lines.close();
      process.stdin.destroy();
      return;
    }
    send({ id: message.id, result: { turn: { id } } });
    for (const notification of step.notifications ?? [])
      send({
        ...notification,
        params: { threadId, turnId: id, ...notification.params },
      });
    const current = step;
    function finish() {
      const reply = current.replies?.[turn - 1] ?? current.output;
      for (const notification of current.deferredNotifications ?? [])
        send({
          ...notification,
          params: { threadId, turnId: id, ...notification.params },
        });
      send({
        method: 'item/completed',
        params: {
          threadId,
          turnId: id,
          item: {
            id: 'message',
            type: 'agentMessage',
            text: typeof reply === 'string' ? reply : JSON.stringify(reply),
          },
        },
      });
      if (current.exitAfterReply) {
        process.exitCode = 7;
        lines.close();
        process.stdin.destroy();
        return;
      }
      if (current.usage !== undefined)
        send({
          method: 'thread/tokenUsage/updated',
          params: { threadId, turnId: id, tokenUsage: current.usage },
        });
      send({
        method: 'turn/completed',
        params: {
          threadId,
          turn: { id, status: current.failAfterReply ? 'failed' : 'completed' },
        },
      });
    }
    if (current.waitForFile) {
      const timer = setInterval(() => {
        if (existsSync(resolve(current.waitForFile ?? ''))) {
          clearInterval(timer);
          finish();
        }
      }, 20);
    } else finish();
  }
});
