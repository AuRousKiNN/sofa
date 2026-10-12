/** 无模型的真实 stdio 进程，支持可控协作事件；计划与计数在测试临时目录中。 */
export const roleRuntimeSource = String.raw`
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
if (process.argv.includes('--version')) {
  process.stdout.write('codex-cli ' + readFileSync(versionPath, 'utf8').trim() + '\n');
  process.exit(0);
}
const input = createInterface({ input: process.stdin });
let threadId, turnId, threadConfig, instructions;
let keepAlive;
function wire(value) { process.stdout.write(JSON.stringify(value) + '\n'); }
function notify(method, params) { wire({ method, params }); }
function response(row, result) { wire({ id: row.id, result }); }
function terminal(status, text) { notify('turn/completed', { threadId, turn: { id: turnId, status, error: status === 'failed' ? { message: '测试 runtime 失败' } : null, items: text === undefined ? [] : [{ id: 'answer', type: 'agentMessage', text, phase: 'final_answer' }] } }); }
input.on('line', (line) => {
  const row = JSON.parse(line);
  if (row.method === 'initialize') response(row, { userAgent: 'codex/test', codexHome: '/fixture', platformOs: process.platform });
  else if (row.method === 'model/list') response(row, { data: [{ model: 'test-model', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }], nextCursor: null });
  else if (row.method === 'thread/start' || row.method === 'thread/resume') {
    threadConfig = row.params.config;
    instructions = row.params.developerInstructions;
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    threadId = row.method === 'thread/resume' ? row.params.threadId : 'thread-' + state.length;
    response(row, { thread: { id: threadId }, model: row.params.model, serviceTier: row.params.serviceTier, cwd: row.params.cwd, approvalPolicy: row.params.approvalPolicy, approvalsReviewer: row.params.approvalsReviewer, sandbox: { type: 'workspaceWrite', networkAccess: false, writableRoots: row.params.config.sandbox_workspace_write.writable_roots, excludeTmpdirEnvVar: true, excludeSlashTmp: true }, reasoningEffort: row.params.config.model_reasoning_effort });
  } else if (row.method === 'turn/start') {
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    const plan = JSON.parse(readFileSync(planPath, 'utf8'));
    const step = plan[state.length] || plan.at(-1);
    turnId = 'turn-' + state.length;
    state.push({ threadId, turnId, threadConfig, instructions, prompt: row.params.input, resumed: state.some((item) => item.threadId === threadId) });
    writeFileSync(statePath, JSON.stringify(state));
    notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [], error: null } });
    response(row, { turn: { id: turnId, status: 'inProgress', items: [], error: null } });
    const text = typeof step.output === 'string' ? step.output : JSON.stringify(step.output);
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'answer', delta: text });
    if (step.mutate) { for (const item of step.mutate) { mkdirSync(dirname(item.path), { recursive: true }); writeFileSync(item.path, item.text); } }
    const n = (state.length + 1) * 20;
    const usage = { inputTokens: 12, cachedInputTokens: 5, outputTokens: 8, reasoningOutputTokens: 2, totalTokens: 20 };
    notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { ...(step.noLast ? {} : { last: usage }), total: { ...usage, inputTokens: n * .6, cachedInputTokens: n * .25, outputTokens: n * .4, reasoningOutputTokens: n * .1, totalTokens: n } } });
    process.stderr.write('真实角色诊断\n');
    function planned(events) {
      for (const event of events || []) {
        const params = JSON.parse(JSON.stringify(event.params).replaceAll('$parent', threadId).replaceAll('$turn', turnId));
        notify(event.method, params);
      }
    }
    planned(step.events);
    notify('fixture/ready', { threadId, turnId });
    writeFileSync(statePath + '.ready', JSON.stringify({threadId, turnId}));
    if (step.keepAlive) { keepAlive = setInterval(() => {}, 1000); process.on('SIGTERM', () => {}); }
    if (step.status === 'broken') { process.stdout.write('invalid JSON\n'); return; }

    if (step.status === 'hang') return;
    if (step.status === 'unknown') { input.close(); process.stdin.destroy(); return; }
    terminal(step.status || 'completed', text);
    planned(step.afterTerminal);
  } else if (row.method === 'turn/interrupt') {
    response(row, {});
    terminal('interrupted');
  }
});
`;
