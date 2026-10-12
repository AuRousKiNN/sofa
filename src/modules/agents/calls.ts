import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type {
  AgentCall,
  AgentCallContext,
  AgentGateReport,
  AgentOutput,
  WorkflowValue,
} from '../../workflow-contract.js';
import type {
  AgentCallRecord,
  AgentExecutionContext,
  Agents,
  AgentsOptions,
  AgentThreadRecord,
} from './calls-types.js';
import { AgentCallError } from './calls-types.js';
import { withRoleWriteProtection } from './protection.js';
import { RoleWriteProtectionError } from './types.js';
import type { CodexTurnOptions, CodexTurnResult } from './types.js';
import { agentRepository } from './repository.js';
import { delegationConfiguration } from './delegation-config.js';
import { encode, errorValue, freeze, object, output, value } from './values.js';

const JSON_FIX_ATTEMPTS = 2,
  MAX_TURNS = 12;
function nonempty(input: unknown, label: string): asserts input is string {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0'))
    throw new TypeError(`${label} 必须是有效文本`);
}
function path(input: string, root: string) {
  nonempty(input, '路径');
  return resolve(root, input);
}
function report(input: unknown): AgentGateReport {
  const fields = object(value(input));
  if (
    !Array.isArray(fields.violations) ||
    !fields.violations.every(
      (item: unknown) => typeof item === 'string' && item.trim(),
    )
  )
    throw new TypeError('gate 必须返回有效 violations 列表');
  return {
    violations: fields.violations,
    ...(fields.checks === undefined ? {} : { checks: fields.checks }),
  };
}
function compatible(
  context: AgentExecutionContext,
  roleConfigHash: string | null,
) {
  const config = context.configuration;
  return encode({
    backend: 'codex',
    roleConfigHash,
    ...config.agents[context.role],
    fast: config.codex.fast_mode,
    auth: config.codex.auth,
    approval: config.codex.approval_mode,
    protectedFiles: config.defaults.protected_files,
    access: context.workspaceAccess,
  });
}

/** 一次角色调用拥有修正循环、快照与事实；进程范围和连接始终由本次运行持有。 */
export function createAgents(dependencies: AgentsOptions): Agents {
  const { database, processes } = dependencies;
  if (database.scope !== 'global')
    throw new TypeError('角色事实使用全局数据库');
  let busy = false;
  return {
    async call<T extends AgentOutput>(
      context: AgentExecutionContext,
      options: AgentCall<T>,
    ): Promise<T> {
      if (busy)
        throw new AgentCallError(
          null,
          'usage',
          new Error('同一执行范围不能并发调用角色'),
        );
      busy = true;
      let record: AgentCallRecord | undefined,
        mapped: AgentThreadRecord | undefined;
      let actual: WorkflowValue = null,
        returned: T | undefined;
      const turns: { id: number; base: string; result: CodexTurnResult }[] = [];
      const cleanupErrors: unknown[] = [];
      let cause: unknown,
        failed = false,
        evidenceFailed = false,
        operation: AgentCallError['operation'] = 'usage';
      let latest: CodexTurnResult | undefined;
      let activeTurn: { id: number; base: string } | undefined;
      try {
        context.signal.throwIfAborted();
        nonempty(options.prompt, '提示词');
        nonempty(options.developerInstructions, '角色指令');
        if (
          typeof options.validate !== 'function' ||
          options.gates?.some((gate) => typeof gate !== 'function')
        )
          throw new TypeError('角色校验与 gates 必须是函数');
        object(value(options.outputSchema));
        if (!Number.isSafeInteger(context.retries) || context.retries < 0)
          throw new TypeError('gate 修正预算必须是非负整数');
        for (const item of [
          context.workspacePath,
          context.mainWorkspacePath,
          context.dataPath,
        ])
          if (!isAbsolute(item)) throw new TypeError('角色执行路径必须绝对');
        const config = context.configuration.agents[context.role];
        if (!config) throw new TypeError('阶段 owner 必须是已知角色');
        if (
          context.workspaceAccess === 'read' &&
          context.role !== 'scout' &&
          context.role !== 'reviewer'
        )
          throw new Error('只读工作流只能调用 scout/reviewer');
        const delegation = delegationConfiguration(
          context.role,
          context.workspacePath,
          config.subagents,
        );
        const scoped = ['planner', 'decomposer', 'documenter'].includes(
          context.role,
        );
        if (scoped !== Boolean(options.target))
          throw new Error(
            'planner/decomposer/documenter 必须绑定目标，其他角色不能扩大写入范围',
          );
        operation = 'evidence';
        // 初始记录、thread 占有与阶段关联同事务，任何一步失败均不启动模型。
        record = database.transaction((db) => {
          const repo = agentRepository(db);
          const row = repo.begin({
            runId: processes.host.runId,
            hostProcessId: processes.host.id,
            projectId: context.projectId,
            workspacePath: context.workspacePath,
            role: context.role,
            model: config.model,
            configuration: encode(context.configuration),
            directory: '',
            startedAt: new Date().toISOString(),
            status: 'running',
          });
          const directory = join(context.dataPath, 'agents', `call-${row.id}`);
          repo.directory(row.id, directory);
          const saved = repo.get(row.id);
          if (!saved) throw new Error('角色初始事实未保存');
          mapped = repo.claim(
            saved,
            compatible(context, delegation.policy.configSha256 ?? null),
          );
          context.onRecord(saved, db);
          return saved;
        });
        const callId = record.id,
          directory = record.directory;
        context.onProgress?.(record);
        const reportDirectory = join(record.directory, 'reports'),
          handoffDirectory = join(record.directory, 'handoff');
        const target = options.target
          ? {
              kind: options.target.kind,
              path: path(
                options.target.path,
                context.role === 'documenter'
                  ? reportDirectory
                  : context.workspacePath,
              ),
            }
          : null;
        mkdirSync(reportDirectory, { recursive: true, mode: 0o700 });
        mkdirSync(handoffDirectory, { mode: 0o700 });
        const callContext: AgentCallContext = Object.freeze({
          reportDirectory,
          handoffDirectory,
          workspacePath: context.workspacePath,
          signal: context.signal,
        });
        const prompt =
          options.prompt +
          '\n\n宿主上下文：\n' +
          encode({
            reportDirectory,
            handoffDirectory,
            previous: options.previous ?? null,
            target,
          });
        const instructions =
          options.developerInstructions +
          (delegation.policy.enabled
            ? `\n仅可委派 ${delegation.policy.role} 进行只读调查，最多并发 ${delegation.policy.maxConcurrent} 个。禁止子代理递归或调用 SOFA orchestrator skill。汇总前必须等待全部子代理完成，失败或取消时负责关闭子代理。`
            : '\n禁止委派或创建子代理。') +
          '\n禁止自行提交 Git。报告与交接仅写宿主指定目录。';
        const evidence = (name: string, text: string) =>
          writeFileSync(join(directory, name), text, {
            encoding: 'utf8',
            mode: 0o600,
            flag: 'wx',
          });
        evidence('prompt.md', prompt);
        evidence('instructions.md', instructions);
        evidence('output.schema.json', encode(options.outputSchema));
        if (delegation.contents !== null)
          evidence('recon.toml', delegation.contents);
        const delegationPolicy = delegation.policy.enabled
          ? { ...delegation.policy, configFile: join(directory, 'recon.toml') }
          : delegation.policy;
        evidence('delegation.json', encode(delegationPolicy));
        const runOptions: Omit<CodexTurnOptions, 'prompt'> = {
          ...(dependencies.executablePath
            ? { executablePath: dependencies.executablePath }
            : {}),
          cwd: context.workspacePath,
          model: config.model,
          effort: config.thinking,
          developerInstructions: instructions,
          outputSchema: value(options.outputSchema),
          sandbox: {
            type: 'workspaceWrite',
            networkAccess: false,
            writableRoots: [
              ...(context.workspaceAccess === 'write' &&
              context.role !== 'reviewer' &&
              context.role !== 'scout'
                ? [context.workspacePath]
                : []),
              reportDirectory,
              handoffDirectory,
            ],
            excludeTmpdirEnvVar: true,
            excludeSlashTmp: true,
          },
          fastMode: context.configuration.codex.fast_mode,
          subagents: delegationPolicy,
          startupTimeoutMs:
            context.configuration.codex.startup_timeout_s * 1000,
          turnTimeoutMs: context.configuration.codex.turn_timeout_s * 1000,
          shutdownGraceMs: context.configuration.codex.shutdown_grace_s * 1000,
          signal: context.signal,
          onEvent: (event) => {
            if (!activeTurn) throw new Error('角色事件没有所属 turn');
            try {
              const turnId = activeTurn.id;
              database.transaction((db) =>
                agentRepository(db).observeTurn(callId, turnId, event),
              );
            } catch (cause) {
              evidenceFailed = true;
              throw new AgentCallError(callId, 'evidence', cause);
            }
          },
          ...(context.forceSignal ? { forceSignal: context.forceSignal } : {}),
        };
        operation = 'protection';
        returned = await withRoleWriteProtection(
          {
            role: context.role,
            workspacePath: context.workspacePath,
            mainWorkspacePath: context.mainWorkspacePath,
            runDirectory: context.dataPath,
            reportDirectory,
            handoffDirectory,
            writes: config.writes,
            protectedFiles: context.configuration.defaults.protected_files,
            protectedPaths: context.protectedPaths,
            readonlyPaths: [
              ...(options.readonlyPaths ?? []).map((item) =>
                path(item, context.workspacePath),
              ),
              ...(delegation.source ? [delegation.source] : []),
            ],
            ...(target
              ? {
                  writeScope: target,
                }
              : {}),
          },
          {
            processes,
            workspaces: dependencies.workspaces,
            onTurnResult(result) {
              latest = result;
              if (!activeTurn) throw new Error('角色 turn 没有初始记录');
              turns.push({ ...activeTurn, result });
              cleanupErrors.push(...result.cleanupErrors);
              const turnId = activeTurn.id;
              try {
                database.transaction((db) =>
                  agentRepository(db).saveTurn(callId, turnId, result),
                );
              } catch (cause) {
                evidenceFailed = true;
                throw new AgentCallError(callId, 'evidence', cause);
              }
            },
          },
          async (turn) => {
            let count = 0;
            let threadId = mapped?.threadId ?? undefined;
            let runtime =
              mapped?.executablePath && mapped.runtimeVersion
                ? {
                    executablePath: mapped.executablePath,
                    version: mapped.runtimeVersion,
                  }
                : undefined;
            async function send(
              text: string,
              purpose: 'initial' | 'structure' | 'gate',
            ) {
              context.signal.throwIfAborted();
              if (++count > MAX_TURNS)
                throw new AgentCallError(
                  callId,
                  'output',
                  new Error('角色调用耗尽 12 个 turn 上限'),
                );
              const base = join(directory, `turn-${count}`);
              operation = 'evidence';
              const row = database.transaction((db) =>
                agentRepository(db).beginTurn({
                  callId,
                  sequence: count,
                  purpose,
                  prompt: text,
                  startedAt: new Date().toISOString(),
                  stdoutPath: `${base}.stdout.jsonl`,
                  stderrPath: `${base}.stderr.log`,
                  outputPath: `${base}.output.txt`,
                }),
              );
              activeTurn = { id: row.id, base };
              operation = 'runtime';
              const result = await turn({
                ...runOptions,
                prompt: text,
                ...(threadId ? { threadId } : {}),
                ...(runtime ? { expectedRuntime: runtime } : {}),
              });
              threadId = result.threadId ?? threadId;
              if (result.runtime.executablePath && result.runtime.version)
                runtime = {
                  executablePath: result.runtime.executablePath,
                  version: result.runtime.version,
                };
              if (result.status !== 'completed')
                throw new AgentCallError(
                  callId,
                  'runtime',
                  result.error?.cause ??
                    new Error(result.error?.message ?? result.status),
                );
              if (result.cleanupErrors.length)
                throw new AgentCallError(
                  callId,
                  'runtime',
                  new Error('角色 runtime 必要收尾失败'),
                );
              return result;
            }
            async function parse(result: CodexTurnResult): Promise<T> {
              for (let fixes = 0; ; fixes++) {
                let checked: T;
                try {
                  const input: unknown = JSON.parse(result.text);
                  const validated = options.validate(object(value(input)));
                  const json = value(validated);
                  output(json);
                  checked = freeze(validated);
                } catch (error) {
                  operation = 'evidence';
                  database.transaction((db) =>
                    agentRepository(db).saveOutput({
                      callId,
                      turnId: activeTurn!.id,
                      valid: false,
                      error: encode(errorValue(error)),
                      gates: '[]',
                      recordedAt: new Date().toISOString(),
                    }),
                  );
                  if (fixes >= JSON_FIX_ATTEMPTS)
                    throw new AgentCallError(callId, 'output', error);
                  result = await send(
                    `输出 JSON、结构或业务校验失败：${error instanceof Error ? error.message : String(error)}。请仅返回符合原输出结构的 JSON 对象。`,
                    'structure',
                  );
                  continue;
                }
                actual = value(checked);
                operation = 'evidence';
                database.transaction((db) =>
                  agentRepository(db).saveOutput({
                    callId,
                    turnId: activeTurn!.id,
                    valid: true,
                    output: encode(actual),
                    gates: '[]',
                    recordedAt: new Date().toISOString(),
                  }),
                );
                if (checked.status === 'fail')
                  throw new AgentCallError(
                    callId,
                    'role',
                    new Error(checked.summary),
                    actual,
                  );
                return checked;
              }
            }
            let result = await parse(await send(prompt, 'initial'));
            for (let gateAttempt = 0; ; gateAttempt++) {
              context.signal.throwIfAborted();
              const reports: AgentGateReport[] = [];
              operation = 'gate';
              for (const gate of options.gates ?? [])
                reports.push(report(await gate(result, callContext)));
              const violations = reports.flatMap((item) => item.violations);
              operation = 'evidence';
              database.transaction((db) =>
                agentRepository(db).saveOutput({
                  callId,
                  turnId: activeTurn!.id,
                  valid: true,
                  output: encode(actual),
                  gates: encode({ attempt: gateAttempt + 1, reports }),
                  recordedAt: new Date().toISOString(),
                }),
              );
              if (!violations.length) return result;
              if (gateAttempt >= context.retries)
                throw new AgentCallError(
                  callId,
                  'gate',
                  new Error(`gate 修正预算耗尽：${violations.join('；')}`),
                );
              result = await parse(
                await send(
                  `上次输出未通过 gate：\n${violations.join('\n')}\n修正问题并仅返回原结构 JSON。`,
                  'gate',
                ),
              );
            }
          },
        );
      } catch (error) {
        failed = true;
        cause = error;
        if (error instanceof AgentCallError) operation = error.operation;
        if (operation === 'evidence') evidenceFailed = true;
        if (error instanceof RoleWriteProtectionError) {
          operation = 'protection';
          cleanupErrors.push(...error.cleanupErrors);
        }
      } finally {
        if (record) {
          // 快照关闭后才写日志，避免宿主保存被误判为角色越界。SQLite 在每个 turn 核查前已保存实际结果。
          for (const item of turns) {
            try {
              for (const [suffix, text] of [
                ['stdout.jsonl', item.result.stdout],
                ['stderr.log', item.result.stderr],
                ['output.txt', item.result.text],
              ] as const)
                writeFileSync(`${item.base}.${suffix}`, text, {
                  encoding: 'utf8',
                  mode: 0o600,
                  flag: 'wx',
                });
              database.transaction((db) =>
                agentRepository(db).logs(record!.id, item.id),
              );
            } catch (error) {
              cleanupErrors.push(error);
            }
          }
          try {
            writeFileSync(
              join(record.directory, 'output.json'),
              encode(actual),
              { encoding: 'utf8', mode: 0o600, flag: 'wx' },
            );
          } catch (error) {
            cleanupErrors.push(error);
          }
          try {
            const runtimeComplete =
              latest?.status === 'completed' &&
              latest.runtime.version !== null &&
              latest.runtime.executablePath !== null &&
              latest.threadId !== null &&
              latest.cleanupErrors.length === 0;
            database.transaction((db) =>
              agentRepository(db).complete(
                record!.id,
                {
                  status:
                    cleanupErrors.length || evidenceFailed
                      ? 'evidence-failed'
                      : failed
                        ? context.signal.aborted
                          ? 'cancelled'
                          : 'fail'
                        : 'success',
                  output: actual === null ? null : encode(actual),
                  error: failed
                    ? encode(errorValue(cause))
                    : cleanupErrors.length
                      ? encode(errorValue(cleanupErrors[0]))
                      : null,
                  cleanupErrors: encode(
                    cleanupErrors.map((error) => errorValue(error)),
                  ),
                  evidenceComplete:
                    cleanupErrors.length === 0 && !evidenceFailed,
                },
                runtimeComplete ? 'idle' : 'failed',
              ),
            );
            const saved = agentRepository(database.db).get(record.id);
            if (saved) context.onProgress?.(saved);
          } catch (error) {
            cleanupErrors.push(error);
          }
        }
        busy = false;
      }
      if (failed || cleanupErrors.length)
        throw new AgentCallError(
          record?.id ?? null,
          failed ? operation : 'evidence',
          failed ? cause : cleanupErrors[0],
          actual,
          turns.map((item) => item.result),
          cleanupErrors,
        );
      if (!returned)
        throw new AgentCallError(
          record?.id ?? null,
          'output',
          new Error('角色调用未取得业务结果'),
        );
      return returned;
    },
  };
}
