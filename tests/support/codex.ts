import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('协议夹具需要对象');
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('协议夹具需要文本');
  return value;
}
function send(value: unknown) {
  process.stdout.write(JSON.stringify(value) + '\n');
}
if (process.argv.includes('--version')) console.log('codex-cli 0.0.0-test');
else {
  const script = text(process.env.SOFA_TEST_SCRIPT);
  const steps: unknown = JSON.parse(readFileSync(script, 'utf8'));
  if (!Array.isArray(steps)) throw new Error('场景必须提供 turn 列表');
  let thread: Record<string, unknown> = {};
  const threadId = 'fixture-thread',
    turnId = 'fixture-turn';
  for await (const line of createInterface({ input: process.stdin })) {
    const row = object(JSON.parse(line));
    const params = object(row.params ?? {});
    const reply = (result: unknown) => send({ id: row.id, result });
    switch (row.method) {
      case 'initialize':
        reply({ userAgent: 'sofa-test' });
        break;
      case 'initialized':
        break;
      case 'model/list':
        reply({
          data: ['gpt-6-sol', 'gpt-6.1-sol', 'gpt-6-astra'].map((model) => ({
            model,
            supportedReasoningEfforts: ['medium', 'high', 'xhigh'].map(
              (reasoningEffort) => ({ reasoningEffort }),
            ),
          })),
          nextCursor: null,
        });
        break;
      case 'thread/start':
      case 'thread/resume': {
        thread = params;
        const config = object(params.config);
        const sandbox = object(config.sandbox_workspace_write ?? {});
        reply({
          thread: { id: threadId },
          model: params.model,
          cwd: params.cwd,
          serviceTier: params.serviceTier,
          approvalPolicy: params.approvalPolicy,
          approvalsReviewer: params.approvalsReviewer,
          reasoningEffort: config.model_reasoning_effort,
          sandbox: {
            type: 'workspaceWrite',
            networkAccess: false,
            writableRoots: sandbox.writable_roots,
            excludeTmpdirEnvVar: sandbox.exclude_tmpdir_env_var,
            excludeSlashTmp: sandbox.exclude_slash_tmp,
          },
        });
        break;
      }
      case 'turn/start': {
        const cursor = script + '.cursor';
        const index = existsSync(cursor)
          ? Number(readFileSync(cursor, 'utf8'))
          : 0;
        const step = object(steps[index]);
        writeFileSync(cursor, String(index + 1));
        const input = params.input;
        if (!Array.isArray(input)) throw new Error('缺少 turn input');
        const prompt = text(object(input[0]).text);
        const marker = '\n\n宿主上下文：\n';
        const context = object(
          JSON.parse(prompt.slice(prompt.lastIndexOf(marker) + marker.length)),
        );
        const replacements: Record<string, string> = {
          $REPORT: text(context.reportDirectory),
          $HANDOFF: text(context.handoffDirectory),
          $WORKSPACE: text(thread.cwd),
        };
        const expand = (value: string) =>
          Object.entries(replacements).reduce(
            (result, [key, replacement]) => result.replaceAll(key, replacement),
            value,
          );
        for (const [path, contents] of Object.entries(
          object(step.files ?? {}),
        )) {
          const target = expand(path);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, expand(text(contents)));
        }
        reply({ turn: { id: turnId, status: 'inProgress' } });
        if (step.wait === true) {
          writeFileSync(join(text(thread.cwd), 'codex-ready'), 'ready');
          break;
        }
        const output: unknown = JSON.parse(expand(JSON.stringify(step.output)));
        send({
          method: 'turn/completed',
          params: {
            threadId,
            turn: {
              id: turnId,
              status: 'completed',
              items: [
                {
                  type: 'agentMessage',
                  id: 'answer',
                  phase: 'final_answer',
                  text: JSON.stringify(output),
                },
              ],
            },
          },
        });
        break;
      }
      case 'turn/interrupt':
        reply({});
        send({
          method: 'turn/completed',
          params: {
            threadId,
            turn: { id: turnId, status: 'interrupted', items: [] },
          },
        });
        break;
      default:
        throw new Error(`未定义的协议操作：${String(row.method)}`);
    }
  }
}
