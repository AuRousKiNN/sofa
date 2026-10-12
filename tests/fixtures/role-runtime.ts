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
let interruptMode;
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
    interruptMode = step.interruptMode;
    turnId = 'turn-' + state.length;
    state.push({ threadId, turnId, threadConfig, instructions, prompt: row.params.input, resumed: state.some((item) => item.threadId === threadId) });
    writeFileSync(statePath, JSON.stringify(state));
    notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [], error: null } });
    response(row, { turn: { id: turnId, status: 'inProgress', items: [], error: null } });
    const promptText = row.params.input[0].text;
    const hostPrompt = promptText.includes('\n\n宿主上下文：\n') ? promptText : state.findLast((item) => item.prompt[0].text.includes('\n\n宿主上下文：\n'))?.prompt[0].text;
    const host = step.role ? JSON.parse(hostPrompt.split('\n\n宿主上下文：\n')[1]) : null;
    const reportPath = host ? host.reportDirectory + '/' + step.role + '.md' : '';
    const expanded = JSON.parse(JSON.stringify(step).replaceAll('$report', reportPath).replaceAll('$executionDraft', host?.target ? host.target.path + '/execution.md' : '').replaceAll('$overviewDraft', host?.target ? host.target.path + '/overview.md' : '').replaceAll('$workspace', process.cwd()).replaceAll('$handoff', host ? host.handoffDirectory + '/plan.md' : ''));
    const text = typeof expanded.output === 'string' ? expanded.output : JSON.stringify(expanded.output);
    if (host && step.report !== false) writeFileSync(reportPath, '实际角色报告：' + step.role);
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'answer', delta: text });
    if (expanded.mutate) { for (const item of expanded.mutate) { mkdirSync(dirname(item.path), { recursive: true }); writeFileSync(item.path, item.text); } }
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
    writeFileSync(statePath + '.ready', JSON.stringify({threadId, turnId, pid: process.pid}));
    if (step.keepAlive) { keepAlive = setInterval(() => {}, 1000); process.on('SIGTERM', () => { if (step.termPath) writeFileSync(step.termPath, 'term'); }); }
    if (step.identityGate) { const timer = setInterval(() => { try { readFileSync(step.identityGate); } catch { return; } process.title = 'sofa_role_changed_identity'; writeFileSync(step.identityGate + '.changed', 'changed'); clearInterval(timer); }, 20); }
    if (step.status === 'broken') { process.stdout.write('invalid JSON\n'); return; }

    if (step.status === 'hang') return;
    if (step.status === 'unknown') { input.close(); process.stdin.destroy(); return; }
    terminal(step.status || 'completed', text);
    planned(step.afterTerminal);
  } else if (row.method === 'turn/interrupt') {
    if (interruptMode === 'ignore') return;
    response(row, {});
    terminal(interruptMode === 'complete' ? 'completed' : 'interrupted');
  }
});
`;
