/** 确定性测试进程源码，不调用模型；由测试写入临时可执行文件。 */
export const protocolProcessSource = String.raw`
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
if (process.argv.includes('--version')) {
  if (scenario === 'version-hang') {
    process.on('SIGTERM', () => {});
    writeFileSync('.version-ready', 'ready');
    setInterval(() => {}, 1000);
    await new Promise(() => {});
  }
  process.stdout.write(scenario === 'bad-version' ? 'unknown version\n' : 'codex-cli 0.test\n');
  process.exit(0);
}
if (process.argv.slice(2).join(' ') !== 'app-server --listen stdio://') process.exit(20);
const input = createInterface({ input: process.stdin });
const held = setInterval(() => {}, 1000);
const stubborn = ['stubborn', 'ack-only', 'identity', 'interrupt-rejected', 'completed-identity'];
if (stubborn.includes(scenario)) process.on('SIGTERM', () => {});
input.on('close', () => { if (!stubborn.includes(scenario)) clearInterval(held); });
function wire(value) { process.stdout.write(JSON.stringify(value) + '\r\n'); }
function response(row, result) { wire({ id: row.id, result }); }
function notify(method, params) { wire({ method, params }); }
function refuse(row) { wire({ id: row.id, error: { code: -32602, message: '必要能力被拒绝', data: { capability: row.method } } }); }
const usage = { inputTokens: 12, cachedInputTokens: 5, outputTokens: 8, reasoningOutputTokens: 2, totalTokens: 20 };
const scope = { threadId: 'thread-main', turnId: 'turn-main' };
const turn = (status, error = null) => ({ id: scope.turnId, status, items: [], error });
let initialized = false;
input.on('line', (line) => {
  const row = JSON.parse(line);
  if (!row.method) { notify('fixture/clientResponse', row); return; }
  notify('fixture/clientRequest', row);
  if (scenario === 'reject-' + row.method) { refuse(row); return; }
  if (row.method === 'initialize') {
    if (scenario === 'startup-hang') return;
    if (scenario === 'startup-exit') { process.exit(0); return; }
    response(row, { userAgent: 'codex/0.test (test)', codexHome: '/fixture', platformOs: process.platform });
  } else if (row.method === 'initialized') {
    initialized = true;
  } else if (row.method === 'model/list') {
    if (!initialized) process.exit(21);
    const model = { model: 'test-model', supportedReasoningEfforts: [{ reasoningEffort: scenario === 'unsupported-effort' ? 'low' : 'high' }] };
    response(row, { data: scenario === 'unsupported-model' || ((scenario === 'catalog-pages' || scenario === 'catalog-loop') && !row.params.cursor) ? [] : [model], nextCursor: scenario === 'catalog-loop' ? 'page' : scenario === 'catalog-pages' && !row.params.cursor ? 'page' : null });
  } else if (row.method === 'thread/start' || row.method === 'thread/resume') {
    const sandbox = row.params.sandbox === 'workspace-write'
      ? { type: 'workspaceWrite', networkAccess: false, writableRoots: row.params.config.sandbox_workspace_write.writable_roots, excludeTmpdirEnvVar: row.params.config.sandbox_workspace_write.exclude_tmpdir_env_var, excludeSlashTmp: row.params.config.sandbox_workspace_write.exclude_slash_tmp }
      : { type: 'readOnly', networkAccess: false };
    response(row, { thread: { id: scope.threadId }, model: scenario === 'model-ignored' ? 'fallback' : row.params.model, modelProvider: 'fixture', serviceTier: scenario === 'default-tier-null' ? null : scenario === 'fast-ignored' ? 'default' : row.params.serviceTier, cwd: row.params.cwd, approvalPolicy: row.params.approvalPolicy, approvalsReviewer: scenario === 'reviewer-ignored' ? 'user' : row.params.approvalsReviewer, sandbox: scenario === 'sandbox-ignored' ? { type: 'dangerFullAccess' } : sandbox, reasoningEffort: row.params.config.model_reasoning_effort });
    notify('fixture/threadReady', { threadId: scope.threadId });
  } else if (row.method === 'turn/start') {
    notify('turn/started', { threadId: scope.threadId, turn: turn('inProgress') });
    notify('item/agentMessage/delta', { ...scope, itemId: 'answer', delta: '失败前输出🛋️' });
    notify('thread/tokenUsage/updated', { ...scope, tokenUsage: { last: usage, total: { ...usage, totalTokens: 200 }, modelContextWindow: 4000 } });
    notify('item/completed', { threadId: 'child', turnId: 'child-turn', item: { id: 'child-message', type: 'agentMessage', text: '不得污染父输出', phase: 'final_answer' } });
    notify('thread/tokenUsage/updated', { threadId: 'child', turnId: 'child-turn', tokenUsage: { last: { ...usage, totalTokens: 999 }, total: usage } });
    notify('turn/completed', { threadId: 'child', turn: { id: 'child-turn', status: 'failed', items: [], error: { message: '子失败' } } });
    notify('turn/completed', { threadId: scope.threadId, turn: { id: 'old-turn', status: 'failed', items: [], error: null } });
    notify('item/started', { ...scope, item: { id: 'collab', type: 'collabToolCall', tool: 'spawnAgent', receiverThreadId: 'child' } });
    if (scenario === 'early-terminal') {
      notify('turn/completed', { threadId: scope.threadId, turn: { ...turn('completed'), items: [{ id: 'answer', type: 'agentMessage', text: '提前完成', phase: 'final_answer' }] } });
    }
    if (scenario !== 'no-turn-response') response(row, { turn: turn('inProgress') });
    if (scenario === 'duplicate-response') response(row, { turn: turn('inProgress') });
    notify('fixture/ready', scope);
    if (scenario.startsWith('server-')) {
      wire({ id: row.id, method: scenario.slice(7), params: scope });
      return;
    }
    if (scenario === 'descendant') {
      const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      child.unref();
      setTimeout(() => notify('turn/completed', { threadId: scope.threadId, turn: turn('completed') }), 200);
      return;
    }
    if (scenario === 'completed-identity') { process.title = 'sofa-codex-completed-changed'; notify('turn/completed', { threadId: scope.threadId, turn: turn('completed') }); return; }
    if (scenario === 'identity') { process.title = 'sofa-codex-changed-identity'; return; }
    if (['hang', 'stubborn', 'ack-only', 'interrupt-rejected', 'no-turn-response', 'timeout-stream-error'].includes(scenario)) return;
    if (scenario === 'process-exit') { setTimeout(() => process.exit(9), 20); return; }
    if (['no-terminal', 'unknown-terminal'].includes(scenario)) {
      if (scenario === 'unknown-terminal') notify('turn/completed', { threadId: scope.threadId, turn: turn('other') });
      setTimeout(() => process.exit(0), 20); return;
    }
    if (scenario === 'malformed') { process.stdout.write('{broken json}\n'); return; }
    if (scenario === 'truncated') { process.stdout.write('{"method":'); setTimeout(() => process.exit(0), 20); return; }
    if (scenario === 'bad-id') { wire({ id: 900, result: {} }); return; }
    if (scenario === 'invalid-usage') { notify('thread/tokenUsage/updated', { ...scope, tokenUsage: { last: { ...usage, inputTokens: -1 } } }); return; }
    if (scenario === 'rerouted') { notify('model/rerouted', { ...scope, toModel: 'fallback' }); return; }
    if (scenario === 'early-terminal') return;
    notify('item/completed', { ...scope, item: { id: 'answer', type: 'agentMessage', text: '完整结果🛋️', phase: 'final_answer' } });
    process.stderr.write('诊断信息\n');
    if (scenario === 'failed') notify('turn/completed', { threadId: scope.threadId, turn: turn('failed', { message: '模型调用失败', codexErrorInfo: 'Other' }) });
    else if (scenario === 'interrupted') notify('turn/completed', { threadId: scope.threadId, turn: turn('interrupted') });
    else if (scenario === 'final-frame') { process.stdout.write(JSON.stringify({ method: 'turn/completed', params: { threadId: scope.threadId, turn: turn('completed') } })); setTimeout(() => process.exit(0), 20); }
    else if (scenario === 'split') {
      const bytes = Buffer.from(JSON.stringify({ method: 'turn/completed', params: { threadId: scope.threadId, turn: { ...turn('completed'), items: [{ id: 'answer', type: 'agentMessage', text: '分片结果🛋️', phase: 'final_answer' }] } } }));
      const split = bytes.indexOf(Buffer.from('🛋️')) + 1;
      process.stdout.write(bytes.subarray(0, split));
      setTimeout(() => process.stdout.write(Buffer.concat([bytes.subarray(split), Buffer.from('\n')])), 15);
    } else notify('turn/completed', { threadId: scope.threadId, turn: turn('completed') });
  } else if (row.method === 'turn/interrupt') {
    if (scenario === 'interrupt-rejected') { refuse(row); return; }
    response(row, {});
    if (scenario === 'timeout-stream-error') { process.stdout.write('bad\n'); return; }
    if (['ack-only', 'stubborn', 'identity'].includes(scenario)) return;
    notify('turn/completed', { threadId: scope.threadId, turn: turn('interrupted') });
  }
});
`;
