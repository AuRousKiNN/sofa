import { releaseResources } from '../coordination/index.js';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type {
  FinishOptions,
  DeliveryRecovery,
  AgentCall,
  AgentOutput,
  AgentRole,
  PhaseContext,
  PhaseInfo,
  QualityResult,
  RunContext,
  WorkflowValue,
} from '../../workflow-contract.js';
import { createProcessScope } from '../processes/index.js';
import { CheckOperationError } from '../checks/index.js';
import type { CheckRecord, Checks } from '../checks/index.js';
import { AgentCallError } from '../agents/index.js';
import {
  preparePlanning,
  planningGate,
  publishPlanning,
  prepareDecomposition,
  decompositionGate,
  publishDecomposition,
  createBuildDelivery,
  prepareDeliveryRecovery,
} from '../delivery/index.js';
import type {
  DeliveryCheckpointRecord,
  DecompositionBinding,
  PlanningBinding,
  PlanningContext,
} from '../delivery/index.js';
import type { Agents, AgentCallRecord } from '../agents/index.js';
import type { ProcessClosure, ProcessScope } from '../processes/index.js';
import type { StorageDatabase } from '../storage/index.js';
import { parseWorkflowPublicOptions } from '../workflows/index.js';
import type {
  Workspaces,
  WorkspaceMaterialization,
} from '../workspaces/index.js';
import { prepareRunEnvironment } from './environment.js';
import type {
  RunEnvironment,
  RunEnvironmentDependencies,
  RunEnvironmentOptions,
} from './environment.js';
import { factsRepository } from './facts-repository.js';
import type {
  RunPhaseRecord,
  RunSavedContext,
  RunWorkspaceCommandRecord,
} from './records.js';
import { startRun, finishRun, getRun } from './runs.js';
import type { FinishRunResult, RunOutcome, StartRunResult } from './types.js';
import {
  encode,
  errorMessage,
  errorValue,
  phaseInfo,
  value,
} from './values.js';

export interface ExecuteRunOptions extends RunEnvironmentOptions {
  readonly recovery?: DeliveryRecovery;
  /** 只由确认允许复用该入口的调用方提供；默认新建。 */
  readonly mode?: 'create' | 'reuse' | 'create-or-reuse';
  /** 只负责呈现；全部通知位于数据库短事务外，异常按执行失败收尾。 */
  readonly onProgress?: (progress: RunProgress) => void;
  readonly signal?: AbortSignal;
  /** 第二次终端信号升级；只作用于本次独立执行范围。 */
  readonly forceSignal?: AbortSignal;
}
export type RunProgress =
  | {
      readonly kind: 'started';
      readonly runId: string;
      readonly hostProcessId: number;
      readonly context: RunSavedContext;
    }
  | { readonly kind: 'phase'; readonly phase: RunPhaseRecord }
  | { readonly kind: 'check'; readonly check: CheckRecord }
  | {
      readonly kind: 'agent-call';
      readonly call: AgentCallRecord;
      readonly phaseId: number;
    }
  | {
      readonly kind: 'log';
      readonly phaseId: number | null;
      readonly payload: WorkflowValue;
    }
  | {
      readonly kind: 'workspace-command';
      readonly command: RunWorkspaceCommandRecord;
    };
export interface RunExecutionDependencies {
  readonly database: StorageDatabase;
  /** ~/.sofa/projects，由组装方定位；业务代码不使用隐式 cwd。 */
  readonly dataRoot: string;
  readonly globalWorkflowsDirectory: string;
  /** 同一个能力规划并创建工作树，所有命令归本次独立执行范围。 */
  readonly createServices: (scope: ProcessScope) => Pick<
    RunEnvironmentDependencies,
    'projects'
  > & {
    readonly workspaces: Workspaces;
    readonly checks: Checks;
    readonly agents?: Agents;
  };
}
export type RunExecutionResult =
  | {
      readonly status: 'not-started';
      readonly admission: Exclude<StartRunResult, { status: 'started' }>;
      readonly cleanupErrors: readonly unknown[];
    }
  | {
      readonly status: 'executed';
      readonly runId: string;
      readonly hostProcessId: number;
      /** 提议结果与实际结束提交分别表达；finish=null/retained 不代表已经结束。 */
      readonly outcome: RunOutcome;
      readonly exitCode: 0 | 1 | 2;
      readonly finish: FinishRunResult | null;
      readonly closure: ProcessClosure | null;
      readonly error: unknown;
      readonly cleanupErrors: readonly unknown[];
    };
export class RunUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RunUsageError';
  }
}

/** 准入前已取消且进程范围正常关闭；没有运行记录，保留实际中断起因。 */
export class RunCancellationError extends Error {
  constructor(reason: unknown, cause: unknown) {
    super(`运行准入前已取消：${errorMessage(reason)}`, { cause });
    this.name = 'RunCancellationError';
  }
}

/** 独立于终端信号：传播取消、拥有全部阶段 Promise，并集中保留原始及收尾错误。 */
class Execution {
  readonly pending = new Set<Promise<unknown>>();
  readonly cleanupErrors: unknown[] = [];
  private agentCallsActive = 0;
  private readonly deferredLogs: {
    path: string;
    line: string;
    phaseId: number | null;
  }[] = [];
  get hasActiveAgentCall(): boolean {
    return this.agentCallsActive > 0;
  }
  private state: 'open' | 'sealed' | 'closed' = 'open';
  private active: number | null = null;
  private failure:
    { readonly cause: unknown; readonly outcome: RunOutcome } | undefined;
  private intent: RunOutcome | undefined;
  private code: 0 | 1 | undefined;
  private inputRejected = false;
  get exitCode(): 0 | 1 | 2 {
    return this.cleanupErrors.length
      ? 1
      : this.inputRejected
        ? 2
        : this.outcome.status === 'success'
          ? 0
          : 1;
  }
  private readonly delivery: ReturnType<typeof createBuildDelivery>;
  private finishing: Promise<0 | 1> | null = null;
  readonly context: RunContext;
  constructor(
    private readonly database: StorageDatabase,
    readonly scope: ProcessScope,
    private readonly controller: AbortController,
    environment: RunEnvironment,
    private readonly saved: RunSavedContext,
    private readonly checks: Checks,
    private readonly agents: Agents | undefined,
    private readonly projectId: string,
    private readonly globalWorkflowsDirectory: string,
    private readonly forceSignal: AbortSignal | undefined,
    private readonly progress: (progress: RunProgress) => void,
    workspaces: Workspaces,
    recoverySource?: DeliveryCheckpointRecord,
  ) {
    this.delivery = createBuildDelivery({
      database,
      runId: scope.host.runId,
      hostProcessId: scope.host.id,
      projectId,
      workspacePath: saved.workspacePath,
      dataPath: saved.dataPath,
      configuration: environment.configuration.values,
      workspaces,
      signal: controller.signal,
      ...(saved.recovery && recoverySource
        ? {
            recovery: saved.recovery,
            recoverySource,
            recoveryLog: (message: string) =>
              this.log({ recovery: message }, this.active),
          }
        : {}),
    });
    this.context = Object.freeze({
      runId: scope.host.runId,
      ...(saved.recovery ? { recovery: saved.recovery } : {}),
      signal: controller.signal,
      startupDirectory: saved.startupDirectory,
      mainWorkspacePath: saved.mainWorkspacePath,
      installationPath: saved.installationPath,
      workspacePath: saved.workspacePath,
      dataPath: saved.dataPath,
      workspaceAccess: saved.workspaceAccess,
      configuration: environment.configuration.values,
      log: (payload: WorkflowValue) => {
        this.guard();
        this.log(payload, this.active);
      },
      phase: <T>(
        info: PhaseInfo,
        execute: (phase: PhaseContext) => Promise<T>,
      ) => this.phase(info, execute),
      finish: (options: FinishOptions = {}) => {
        try {
          this.guard();
          if (this.finishing || this.pending.size)
            this.misuse('finish 不能并发或在阶段未结束时调用');
          const task = (async () => {
            let final = options;
            if (this.delivery.active) {
              if (options.accepted !== undefined)
                this.misuse('交付验收由宿主核查，不接受工作流覆盖 accepted');
              final = await this.phase(
                {
                  name: 'delivery_finish',
                  kind: 'code',
                  owner: 'delivery',
                  description:
                    '提交已验证实施与文档，保存范围验收并同步概览和索引',
                },
                async (phase) => {
                  const result = await this.delivery.finish();
                  phase.log({
                    accepted: result.accepted,
                    reason: result.reason,
                  });
                  return result;
                },
              );
            }
            return this.seal(final);
          })();
          this.finishing = task;
          task.then(
            () => {
              this.finishing = null;
            },
            (cause: unknown) => {
              this.finishing = null;
              this.fail(cause, 'delivery-finish');
            },
          );
          return task;
        } catch (cause) {
          return this.rejected<0 | 1>(cause, 'interface');
        }
      },
    });
  }
  notify(progress: RunProgress): void {
    this.progress(progress);
  }
  cleanup(
    cause: unknown,
    location: string,
    phaseId: number | null = null,
  ): void {
    this.cleanupErrors.push(cause);
    try {
      this.database.transaction((db) =>
        factsRepository(db).diagnostic(
          this.scope.host,
          'cleanup',
          location,
          encode(errorValue(cause)),
          phaseId,
        ),
      );
    } catch (error) {
      this.cleanupErrors.push(error);
    }
  }
  fail(cause: unknown, location: string, phaseId: number | null = null): void {
    if (this.failure && Object.is(this.failure.cause, cause)) return;
    this.failure ??= {
      cause,
      outcome: {
        status: this.controller.signal.aborted ? 'cancelled' : 'fail',
        reason: errorMessage(cause),
      },
    };
    try {
      this.database.transaction((db) =>
        factsRepository(db).diagnostic(
          this.scope.host,
          'failure',
          location,
          encode(errorValue(cause)),
          phaseId,
        ),
      );
    } catch (error) {
      this.cleanupErrors.push(error);
    }
  }
  get completed(): boolean {
    return this.state !== 'open' && this.intent !== undefined && !this.failure;
  }
  get error(): unknown {
    return this.failure?.cause ?? null;
  }
  get outcome(): RunOutcome {
    if (this.failure) return this.failure.outcome;
    if (this.cleanupErrors.length)
      return {
        status: 'fail',
        reason: `必要收尾失败：${errorMessage(this.cleanupErrors[0])}`,
      };
    return this.intent ?? { status: 'fail', reason: '工作流未调用 finish' };
  }
  private rejected<T>(cause: unknown, location: string): Promise<T> {
    this.fail(cause, location, this.active);
    const task = Promise.reject<T>(
      cause instanceof Error
        ? cause
        : new Error('工作流接口调用失败', { cause }),
    );
    // 已保存失败；即使调用方漏 await，宿主也消费拒绝，原 Promise 仍向调用者传播。
    task.catch(() => undefined);
    return task;
  }
  private misuse(message: string): never {
    const error = new RunUsageError(message);
    if (this.state !== 'closed') this.fail(error, 'interface', this.active);
    throw error;
  }
  private guard(): void {
    if (this.state !== 'open')
      this.misuse('finish 后或运行收尾后不能继续使用执行能力');
    if (this.controller.signal.aborted) throw this.controller.signal.reason;
  }
  private log(payload: WorkflowValue, phaseId: number | null): void {
    try {
      const json = encode(payload);
      const path = join(
        this.saved.dataPath,
        'logs',
        `host-${this.scope.host.id}.jsonl`,
      );
      const line =
        JSON.stringify({
          recordedAt: new Date().toISOString(),
          phaseId,
          payload: value(payload),
        }) + '\n';
      if (this.hasActiveAgentCall)
        this.deferredLogs.push({ path, line, phaseId });
      else appendFileSync(path, line, { encoding: 'utf8', mode: 0o600 });
      this.database.transaction((db) =>
        factsRepository(db).log(this.scope.host, phaseId, json, path),
      );
      this.progress({ kind: 'log', phaseId, payload });
    } catch (cause) {
      this.fail(cause, 'log', phaseId);
      throw cause;
    }
  }
  private flushLogs(): void {
    // gate/调用期间的宿主日志先保存 SQLite，角色快照关闭后补写文件。
    for (const { path, line, phaseId } of this.deferredLogs.splice(0)) {
      try {
        appendFileSync(path, line, { encoding: 'utf8', mode: 0o600 });
      } catch (cause) {
        this.fail(cause, 'log-file', phaseId);
        this.cleanup(cause, 'log-file', phaseId);
      }
    }
  }
  private phase<T>(
    info: PhaseInfo,
    execute: (phase: PhaseContext) => Promise<T>,
  ): Promise<T> {
    let task: Promise<T>;
    try {
      this.guard();
      if (this.active !== null || this.pending.size)
        this.misuse('阶段不能嵌套或并发执行');
      if (typeof execute !== 'function') this.misuse('阶段执行体必须是函数');
      const validated = phaseInfo(info);
      // 在回调运行前登记 pending；即使调用方漏 await，也能统一等待和失败收尾。
      task = Promise.resolve().then(async () => {
        const phase = this.database.transaction((db) =>
          factsRepository(db).beginPhase(this.scope.host, validated),
        );
        this.active = phase.id;
        let available = true;
        const checkTasks = new Set<Promise<QualityResult>>();
        const callTasks = new Set<Promise<unknown>>();
        const deliveryTasks = new Set<Promise<unknown>>();
        const deliveryOperation =
          <A extends unknown[], R>(method: (...args: A) => Promise<R>) =>
          (...args: A): Promise<R> => {
            let task: Promise<R>;
            try {
              this.guard();
              if (
                !available ||
                validated.kind !== 'code' ||
                this.context.workspaceAccess !== 'write' ||
                callTasks.size ||
                checkTasks.size ||
                deliveryTasks.size
              )
                this.misuse('交付能力仅用于独占的 code 阶段，且须顺序等待');
              task = method(...args);
            } catch (cause) {
              task = this.rejected<R>(cause, 'delivery');
            }
            deliveryTasks.add(task);
            task.then(
              () => deliveryTasks.delete(task),
              (cause: unknown) => {
                deliveryTasks.delete(task);
                this.fail(cause, 'delivery', phase.id);
              },
            );
            return task;
          };
        const delivery: PhaseContext['delivery'] = {
          start: deliveryOperation(this.delivery.workflow.start),
          restore: deliveryOperation(this.delivery.workflow.restore),
          restoreDocument: deliveryOperation(
            this.delivery.workflow.restoreDocument,
          ),
          save: deliveryOperation(this.delivery.workflow.save),
          changes: deliveryOperation(this.delivery.workflow.changes),
          route: deliveryOperation(this.delivery.workflow.route),
          documentContext: deliveryOperation(
            this.delivery.workflow.documentContext,
          ),
          publish: deliveryOperation(this.delivery.workflow.publish),
        };
        const handle: PhaseContext = Object.freeze({
          signal: this.controller.signal,
          delivery,
          call: <T extends AgentOutput>(options: AgentCall<T>): Promise<T> => {
            try {
              this.guard();
              if (!available) this.misuse('阶段结束后不能继续使用该阶段能力');
              if (validated.kind !== 'agent')
                this.misuse('phase.call 只能用于角色阶段');
              const owner = validated.owner;
              if (
                ![
                  'planner',
                  'decomposer',
                  'builder',
                  'scout',
                  'reviewer',
                  'documenter',
                ].includes(owner)
              )
                this.misuse('角色阶段 owner 必须是已知角色');
              if (!this.agents) this.misuse('本次运行未组装角色调用能力');
              if (callTasks.size || checkTasks.size || deliveryTasks.size)
                this.misuse('同一阶段不能并发执行角色与检查');
              const task = this.agentCall(
                {
                  projectId: this.projectId,
                  // 已检查六个合法角色。
                  role: owner as AgentRole,
                  retries: validated.retries ?? 0,
                  workspacePath: this.saved.workspacePath,
                  mainWorkspacePath: this.saved.mainWorkspacePath,
                  dataPath: this.saved.dataPath,
                  workspaceAccess: this.saved.workspaceAccess,
                  protectedPaths: [this.globalWorkflowsDirectory],
                  configuration: this.context.configuration,
                  signal: this.controller.signal,
                  ...(this.forceSignal
                    ? { forceSignal: this.forceSignal }
                    : {}),
                  onRecord: (record, db) =>
                    factsRepository(db).agentCall(
                      this.scope.host,
                      phase.id,
                      record,
                    ),
                  onProgress: (call) =>
                    this.notify({
                      kind: 'agent-call',
                      call,
                      phaseId: phase.id,
                    }),
                },
                options,
              );
              callTasks.add(task);
              this.agentCallsActive++;
              task.then(
                () => {
                  this.agentCallsActive--;
                  this.flushLogs();
                  callTasks.delete(task);
                },
                (cause: unknown) => {
                  this.agentCallsActive--;
                  this.fail(cause, 'agent-call', phase.id);
                  this.flushLogs();
                  if (cause instanceof AgentCallError)
                    for (const error of cause.cleanupErrors)
                      this.cleanup(error, 'agent-evidence', phase.id);
                  callTasks.delete(task);
                },
              );
              return task;
            } catch (cause) {
              return this.rejected<T>(cause, 'agent-call');
            }
          },
          checks: (names?: readonly string[]) => {
            try {
              this.guard();
              if (!available) this.misuse('阶段结束后不能继续使用该阶段能力');
              if (checkTasks.size || callTasks.size || deliveryTasks.size)
                this.misuse('同一阶段不能并发执行角色与检查');
              const task = this.checks.run(
                {
                  configuration: this.context.configuration.quality,
                  workspacePath: this.saved.workspacePath,
                  dataPath: this.saved.dataPath,
                  workspaceAccess: this.saved.workspaceAccess,
                  signal: this.controller.signal,
                  onProgress: (check) =>
                    this.progress({ kind: 'check', check }),
                  onRecord: (record, db) =>
                    factsRepository(db).check(
                      this.scope.host,
                      phase.id,
                      record,
                    ),
                },
                names,
              );
              checkTasks.add(task);
              task.then(
                () => checkTasks.delete(task),
                (cause: unknown) => {
                  this.fail(cause, 'checks', phase.id);
                  if (cause instanceof CheckOperationError)
                    for (const error of cause.cleanupErrors)
                      this.cleanup(error, 'check-evidence', phase.id);
                  checkTasks.delete(task);
                },
              );
              return task;
            } catch (cause) {
              return this.rejected<QualityResult>(cause, 'checks');
            }
          },
          log: (payload: WorkflowValue) => {
            this.guard();
            if (!available) this.misuse('阶段结束后不能继续使用该阶段能力');
            this.log(payload, phase.id);
          },
        });
        try {
          this.progress({ kind: 'phase', phase });
          this.guard();
          const result = await execute(handle);
          if (checkTasks.size) this.misuse('阶段返回时仍有未等待的检查');
          if (callTasks.size) this.misuse('阶段返回时仍有未等待的角色调用');
          if (deliveryTasks.size) this.misuse('阶段返回时仍有未等待的交付操作');
          if (this.failure) throw this.failure.cause;
          this.guard();
          const json = encode(result === undefined ? null : result);
          this.database.transaction((db) =>
            factsRepository(db).endPhase(
              this.scope.host,
              phase.id,
              'success',
              json,
              null,
            ),
          );
          this.phaseProgress(phase.id);
          return result;
        } catch (cause) {
          const phaseStatus = this.controller.signal.aborted
            ? 'cancelled'
            : 'fail';
          this.fail(cause, 'phase', phase.id);
          if (
            (checkTasks.size || callTasks.size || deliveryTasks.size) &&
            !this.controller.signal.aborted
          )
            this.controller.abort(
              new RunUsageError('阶段已结束，取消尚未完成的角色调用或检查'),
            );
          await Promise.allSettled([
            ...checkTasks,
            ...callTasks,
            ...deliveryTasks,
          ]);
          try {
            this.database.transaction((db) =>
              factsRepository(db).endPhase(
                this.scope.host,
                phase.id,
                phaseStatus,
                null,
                encode(errorValue(cause)),
              ),
            );
            this.phaseProgress(phase.id);
          } catch (error) {
            this.cleanup(error, 'phase-end', phase.id);
          }
          throw cause;
        } finally {
          available = false;
          this.active = null;
        }
      });
    } catch (cause) {
      return this.rejected<T>(cause, 'phase');
    }
    this.pending.add(task);
    // 两条分支均消费异常；原始 Promise 仍向工作流传播。
    task.then(
      () => this.pending.delete(task),
      (cause: unknown) => {
        this.fail(cause, 'phase');
        this.pending.delete(task);
      },
    );
    return task;
  }
  /** 注册在角色保护结束后执行；受阻规格登记不改变原角色失败。 */
  private async agentCall<T extends AgentOutput>(
    context: Parameters<Agents['call']>[0],
    options: AgentCall<T>,
  ): Promise<T> {
    const agents = this.agents;
    if (!agents) throw new RunUsageError('本次运行未组装角色调用能力');
    options = await this.delivery.options(context.role, options);
    let binding: PlanningBinding | undefined;
    let decomposition: DecompositionBinding | undefined;
    const planning: PlanningContext = {
      database: this.database,
      runId: this.scope.host.runId,
      hostProcessId: this.scope.host.id,
      projectId: this.projectId,
      workspacePath: this.saved.workspacePath,
      signal: this.controller.signal,
    };
    if (options.planningTarget) {
      if (
        context.role !== 'planner' ||
        options.target ||
        options.decompositionTarget
      )
        throw new RunUsageError(
          'planningTarget 仅用于 planner，不能同时指定 target',
        );
      binding = await preparePlanning(planning, options.planningTarget);
      this.log({ planningTarget: binding.specPath }, this.active);
    }
    if (options.decompositionTarget) {
      if (
        context.role !== 'decomposer' ||
        options.target ||
        options.planningTarget
      )
        throw new RunUsageError(
          'decompositionTarget 仅用于 decomposer，不能同时指定其他目标',
        );
      decomposition = await prepareDecomposition(
        planning,
        options.decompositionTarget,
      );
      this.log(
        {
          decompositionInput: {
            spec: decomposition.specPath,
            outputDirectory: decomposition.outputDirectory,
          },
        },
        this.active,
      );
    }
    const target = binding;
    const taskTarget = decomposition;
    const thisDelivery = this.delivery;
    let callId: number | undefined;
    let result: T;
    try {
      result = await agents.call(
        {
          ...context,
          onRecord(record, db) {
            context.onRecord(record, db);
            thisDelivery.bindCall(record, db);
            callId = record.id;
          },
        },
        {
          ...options,
          ...(taskTarget
            ? {
                readonlyPaths: [
                  ...(options.readonlyPaths ?? []),
                  join(this.saved.workspacePath, taskTarget.specPath),
                ],
                target: {
                  kind: 'directory' as const,
                  path: taskTarget.outputDirectory,
                },
                prompt: `${options.prompt}\n宿主拆分绑定：${JSON.stringify({ spec: { path: taskTarget.specPath }, outputDirectory: taskTarget.outputDirectory, ticketSetPath: taskTarget.ticketSetPath, specKey: taskTarget.specKey })}`,
                gates: [
                  ...(options.gates ?? []),
                  (
                    output: T,
                    callContext: import('../../workflow-contract.js').AgentCallContext,
                  ) => decompositionGate(taskTarget, output, callContext),
                ],
              }
            : {}),
          ...(target
            ? {
                target: { kind: 'file' as const, path: target.specPath },
                gates: [
                  ...(options.gates ?? []),
                  (
                    output: T,
                    callContext: import('../../workflow-contract.js').AgentCallContext,
                  ) => planningGate(target, output, callContext),
                ],
              }
            : {}),
        },
      );
    } catch (cause) {
      if (
        target &&
        callId !== undefined &&
        cause instanceof AgentCallError &&
        cause.operation === 'role' &&
        !cause.cleanupErrors.length &&
        !this.controller.signal.aborted
      ) {
        const actualCall = cause.callId;
        if (actualCall !== null) {
          const directory = join(
            this.saved.dataPath,
            'agents',
            `call-${actualCall}`,
          );
          const gate = await planningGate(target, cause.actualOutput, {
            workspacePath: this.saved.workspacePath,
            reportDirectory: join(directory, 'reports'),
            handoffDirectory: join(directory, 'handoff'),
            signal: this.controller.signal,
          });
          if (gate.violations.length)
            this.log(
              {
                blockedSpecification: {
                  registered: false,
                  violations: gate.violations,
                },
              },
              this.active,
            );
          else {
            try {
              await publishPlanning(planning, target, actualCall, true);
            } catch (error) {
              this.cleanup(
                error,
                'blocked-specification-publication',
                this.active,
              );
            }
          }
        }
      }
      throw cause;
    }
    if (target) {
      if (callId === undefined) throw new Error('planner 调用没有保存实际事实');
      await publishPlanning(planning, target, callId);
      this.log(
        { specification: target.specPath, publication: 'indexed' },
        this.active,
      );
    }
    if (taskTarget) {
      if (callId === undefined)
        throw new Error('decomposer 调用没有保存实际事实');
      await publishDecomposition(planning, taskTarget, callId);
      this.log(
        { ticketSet: taskTarget.ticketSetPath, publication: 'indexed' },
        this.active,
      );
    }
    return result;
  }
  private phaseProgress(id: number): void {
    const phase = factsRepository(this.database.db)
      .phases(this.scope.host.runId, this.scope.host.id)
      .find((phase) => phase.id === id);
    if (phase) this.progress({ kind: 'phase', phase });
  }
  private seal(options: FinishOptions): 0 | 1 {
    this.guard();
    if (this.pending.size || this.active !== null)
      this.misuse('阶段尚未结束，不能调用 finish');
    const fields = value(options);
    if (fields === null || typeof fields !== 'object' || Array.isArray(fields))
      this.misuse('finish 参数必须是对象');
    if (options.accepted !== undefined && typeof options.accepted !== 'boolean')
      this.misuse('accepted 必须是布尔值');
    if (options.reason !== undefined && typeof options.reason !== 'string')
      this.misuse('reason 必须是字符串');
    const phases = factsRepository(this.database.db).phases(
      this.scope.host.runId,
      this.scope.host.id,
    );
    const accepted = options.accepted ?? true;
    this.intent =
      phases.length &&
      phases.every((phase) => phase.status === 'success') &&
      accepted
        ? { status: 'success', reason: null }
        : {
            status: 'fail',
            reason:
              options.reason?.trim() ||
              (phases.length
                ? '本次阶段未全部成功或业务条件未满足'
                : '运行至少需要一个阶段'),
          };
    this.state = 'sealed';
    this.code = this.outcome.status === 'success' ? 0 : 1;
    return this.code;
  }
  async returned(result: unknown): Promise<void> {
    if (this.finishing) {
      this.fail(new RunUsageError('工作流未等待 finish 完成'), 'interface');
      await Promise.allSettled([this.finishing]);
    }
    if (
      result === 2 &&
      this.state === 'open' &&
      !this.pending.size &&
      !this.failure &&
      !this.controller.signal.aborted &&
      !factsRepository(this.database.db).phases(
        this.scope.host.runId,
        this.scope.host.id,
      ).length
    ) {
      this.inputRejected = true;
      this.state = 'sealed';
      this.fail(new Error('工作流输入被拒绝，详见宿主日志'), 'input');
      return;
    }
    if (this.pending.size) {
      this.fail(new RunUsageError('工作流返回时仍有未等待的阶段'), 'interface');
      this.controller.abort(
        new RunUsageError('工作流已经返回，取消尚未完成的阶段'),
      );
    }
    await Promise.allSettled([...this.pending]);
    if (this.state === 'open')
      this.fail(new RunUsageError('工作流未调用 finish'), 'interface');
    else if (result !== this.code)
      this.fail(
        new RunUsageError('工作流返回值必须与 finish 结果一致'),
        'interface',
      );
    if (this.controller.signal.aborted && !this.failure)
      this.fail(this.controller.signal.reason, 'cancel');
  }
  checkpointStopped(): void {
    try {
      this.delivery.stop(this.outcome.status, this.outcome.reason);
    } catch (cause) {
      this.cleanup(cause, 'delivery-checkpoint-stop');
    }
  }
  async stop(): Promise<void> {
    this.state = 'closed';
    if (this.pending.size && !this.controller.signal.aborted)
      this.controller.abort(new Error('运行失败，取消尚未结束的阶段'));
    await Promise.allSettled([...this.pending]);
  }
}

function context(
  environment: RunEnvironment,
  runId: string,
  dataRoot: string,
  recovery?: DeliveryRecovery,
): RunSavedContext {
  return Object.freeze({
    ...(recovery ? { recovery: Object.freeze({ ...recovery }) } : {}),
    startupDirectory: environment.workspace.startupDirectory,
    mainWorkspacePath: environment.project.mainWorkspacePath,
    installationPath: environment.project.installationPath,
    workspacePath: environment.workspace.workspacePath,
    dataPath: join(
      dataRoot,
      encodeURIComponent(environment.project.projectId),
      'runs',
      encodeURIComponent(runId),
    ),
    workflowPath: environment.workflow.path,
    workspaceAccess: environment.parsed.workspaceAccess,
    cancelGraceMs: environment.parsed.publicOptions.cancelGraceMs ?? 1000,
    configuration: value(environment.configuration),
    input: value(environment.parsed.input),
    workspacePlan: value(environment.workspace),
  });
}
function saveCommands(
  database: StorageDatabase,
  execution: Execution,
  saved: RunSavedContext,
  materialized: WorkspaceMaterialization,
): void {
  for (const [index, command] of materialized.commands.entries()) {
    try {
      const base = join(
        saved.dataPath,
        'logs',
        `host-${execution.scope.host.id}-command-${index + 1}`,
      );
      const stdoutPath = `${base}.stdout.log`,
        stderrPath = `${base}.stderr.log`;
      writeFileSync(stdoutPath, command.stdout, {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      });
      writeFileSync(stderrPath, command.stderr, {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      });
      const details = encode({
        file: command.file,
        args: command.args,
        cwd: command.cwd,
        cause: command.cause === null ? null : errorValue(command.cause),
        result:
          command.result === null
            ? null
            : {
                ...command.result,
                errors: command.result.errors.map((error) => errorValue(error)),
              },
      });
      database.transaction((db) =>
        factsRepository(db).command(
          execution.scope.host,
          details,
          stdoutPath,
          stderrPath,
        ),
      );
      const record = factsRepository(database.db)
        .commands(execution.scope.host.runId)
        .at(-1);
      if (record)
        execution.notify({ kind: 'workspace-command', command: record });
    } catch (cause) {
      execution.cleanup(cause, 'workspace-logs');
    }
  }
}
/** 解析拒绝抛异常；准入拒绝返回 not-started；准入后失败返回原始错误及独立收尾错误。
 * 不在进程/文件操作中持有事务。清理诊断和最终结果提交分别返回，失败也在 finally 释放文件锁。
 * 数据库及项目连接由组装方管理；本方法始终拥有并关闭本次进程范围。
 */
export async function executeRun(
  options: ExecuteRunOptions,
  dependencies: RunExecutionDependencies,
): Promise<RunExecutionResult> {
  if (
    !isAbsolute(dependencies.dataRoot) ||
    dependencies.dataRoot.includes('\0')
  )
    throw new TypeError('运行资料根目录必须是绝对路径');
  const flags = parseWorkflowPublicOptions(options.args);
  if (
    (options.mode === 'reuse' || options.mode === 'create-or-reuse') &&
    flags.runId === undefined
  )
    throw new RunUsageError('复用必须提供 --run-id');
  const runId = flags.runId ?? randomUUID();
  if (runId === '.' || runId === '..')
    throw new RunUsageError('运行 ID 不能为 . 或 ..');
  let recoverySource: DeliveryCheckpointRecord | undefined;
  if (options.recovery) {
    const recovery = options.recovery;
    if (
      !['resume', 'retry'].includes(recovery.mode) ||
      recovery.sourceRunId === runId ||
      (options.mode && options.mode !== 'create') ||
      !recovery.sourceRunId.trim() ||
      recovery.sourceRunId.includes('\0')
    )
      throw new RunUsageError('交付恢复要求合法来源、恢复模式与新运行 ID');
    if (
      flags.cwd !== undefined ||
      flags.newWorktree ||
      flags.base !== undefined ||
      flags.branch !== undefined ||
      flags.worktreeDir !== undefined
    )
      throw new RunUsageError('恢复必须使用原执行工作树，不接受工作区选择选项');
    const source = getRun(dependencies.database, recovery.sourceRunId);
    if (!source)
      throw new RunUsageError(`未找到来源运行：${recovery.sourceRunId}`);
    try {
      recoverySource = prepareDeliveryRecovery(dependencies.database, source);
    } catch (cause) {
      throw new RunUsageError(`恢复准入被拒绝：${errorMessage(cause)}`);
    }
    options = {
      ...options,
      workflow: source.workflow,
      recovery: { ...recovery, sourceError: recoverySource.error },
      args: ['--cwd', source.workspacePath, ...options.args],
      requireQuality: true,
    };
  }
  const controller = new AbortController();
  let scope: ProcessScope | undefined, execution: Execution | undefined;
  let closing: Promise<ProcessClosure> | undefined;
  let forceRequested = false;
  const close = (force = false) => {
    forceRequested ||= force;
    if (!scope) return;
    closing = scope.close({ force: forceRequested });
    // 信号回调不能等待；最终收尾统一等待并保存关闭失败。
    closing.catch(() => undefined);
  };
  const abort = () => {
    // finish 已核验完成条件，晚到的取消只参与进程收尾，不改写完成意图。
    if (!execution?.completed)
      controller.abort(options.signal?.reason ?? new Error('运行已取消'));
    // 活跃角色先按协议中断并自行关闭 runtime；其他命令仍由 scope 取消。
    if (!execution?.hasActiveAgentCall) close();
  };
  const force = () => {
    forceRequested = true;
    abort();
    // 活跃角色的 Adapter 已监听 forceSignal，立即终止 runtime。
    // 整体范围须等角色完成文件/index 核查后关闭，避免取消阻断必要保护。
    if (!execution?.hasActiveAgentCall) close(true);
  };
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener('abort', abort, { once: true });
  if (options.forceSignal?.aborted) force();
  else options.forceSignal?.addEventListener('abort', force, { once: true });
  let admission: Exclude<StartRunResult, { status: 'started' }> | undefined;
  let beforeAdmissionError: { cause: unknown } | undefined;
  const earlyCleanup: unknown[] = [];
  let closure: ProcessClosure | null = null,
    finish: FinishRunResult | null = null;
  let admitted = false;
  let location = 'environment';
  try {
    controller.signal.throwIfAborted();
    scope = createProcessScope({
      database: dependencies.database,
      runId,
      graceMs: flags.cancelGraceMs ?? 1000,
    });
    const services = dependencies.createServices(scope);
    const environment = await prepareRunEnvironment(
      { ...options, signal: controller.signal },
      {
        ...services,
        globalWorkflowsDirectory: dependencies.globalWorkflowsDirectory,
      },
    );
    if (environment.parsed.publicOptions.help)
      throw new RunUsageError('帮助请求不能执行工作流');
    controller.signal.throwIfAborted();
    if (
      recoverySource &&
      (environment.project.projectId !== recoverySource.projectId ||
        environment.workspace.workspacePath !== recoverySource.workspacePath ||
        environment.parsed.workspaceAccess !== 'write')
    )
      throw new RunUsageError('恢复项目归属、原工作树或独占写入声明不匹配');
    const saved = context(
      environment,
      runId,
      dependencies.dataRoot,
      options.recovery,
    );
    const started = startRun(dependencies.database, {
      host: scope.host,
      projectId: environment.project.projectId,
      workspacePath: saved.workspacePath,
      workflow: environment.workflow.reference,
      mode:
        options.mode === 'create-or-reuse'
          ? getRun(dependencies.database, runId)
            ? 'reuse'
            : 'create'
          : (options.mode ?? 'create'),
      workspaceAccess: saved.workspaceAccess,
      context: saved,
    });
    if (started.status !== 'started') admission = started;
    else {
      admitted = true;
      execution = new Execution(
        dependencies.database,
        scope,
        controller,
        environment,
        saved,
        services.checks,
        services.agents,
        environment.project.projectId,
        dependencies.globalWorkflowsDirectory,
        options.forceSignal,
        options.onProgress ?? (() => {}),
        services.workspaces,
        recoverySource,
      );
      execution.notify({
        kind: 'started',
        runId,
        hostProcessId: scope.host.id,
        context: saved,
      });
      location = 'run-data';
      mkdirSync(join(saved.dataPath, 'logs'), { recursive: true, mode: 0o700 });
      location = 'workspace';
      const materialized = await services.workspaces.materialize(
        environment.workspace,
        {
          prepare: environment.configuration.values.workspace.prepare,
          signal: controller.signal,
        },
      );
      if (materialized.status === 'failed')
        execution.fail(materialized.error, materialized.stage);
      saveCommands(dependencies.database, execution, saved, materialized);
      if (
        materialized.status === 'ready' &&
        execution.cleanupErrors.length === 0
      ) {
        controller.signal.throwIfAborted();
        location = 'workflow';
        await execution.returned(
          await environment.workflow.entry(
            execution.context,
            environment.parsed.input,
          ),
        );
      }
    }
  } catch (cause) {
    if (execution) execution.fail(cause, location);
    else beforeAdmissionError = { cause };
  } finally {
    try {
      if (execution) {
        try {
          await execution.stop();
        } catch (cause) {
          execution.cleanup(cause, 'execution-stop');
        }
      }
      if (scope) {
        try {
          closing = scope.close({ force: forceRequested });
          closure = await closing;
          for (const result of closure.results)
            for (const error of result.errors) {
              if (execution) execution.cleanup(error, 'scope-close');
              else earlyCleanup.push(error);
            }
          if (!closure.cleanupComplete) {
            const error = new Error('本次受管进程清理未确认，工作树锁仍将释放');
            if (execution) execution.cleanup(error, 'scope-close');
            else earlyCleanup.push(error);
          }
        } catch (cause) {
          if (execution) execution.cleanup(cause, 'scope-close');
          else earlyCleanup.push(cause);
        }
      }
      if (execution) execution.checkpointStopped();
      if (execution && scope) {
        try {
          finish = finishRun(dependencies.database, {
            host: scope.host,
            outcome: execution.outcome,
          });
        } catch (cause) {
          execution.cleanup(cause, 'finish-transaction');
        }
        if (finish?.status !== 'finished') {
          if (finish?.status === 'retained')
            execution.cleanup(
              new Error('运行结束事务未确认：' + finish.reason),
              'finish-transaction',
            );
          execution.checkpointStopped();
        }
      }
    } finally {
      if (scope) {
        try {
          releaseResources(dependencies.database, { host: scope.host });
        } catch (cause) {
          if (execution) execution.cleanup(cause, 'unlock');
          else earlyCleanup.push(cause);
        }
      }
      options.signal?.removeEventListener('abort', abort);
      options.forceSignal?.removeEventListener('abort', force);
    }
  }
  if (beforeAdmissionError) {
    if (earlyCleanup.length)
      throw new AggregateError(
        [beforeAdmissionError.cause, ...earlyCleanup],
        '运行准入前失败及收尾失败',
        { cause: beforeAdmissionError.cause },
      );
    if (controller.signal.aborted)
      throw new RunCancellationError(
        controller.signal.reason,
        beforeAdmissionError.cause,
      );
    throw beforeAdmissionError.cause;
  }
  if (admission)
    return { status: 'not-started', admission, cleanupErrors: earlyCleanup };
  if (!admitted || !execution || !scope)
    throw new Error('运行组织未取得准入结果');
  return {
    status: 'executed',
    runId,
    hostProcessId: scope.host.id,
    outcome: execution.outcome,
    exitCode: execution.exitCode,
    finish,
    closure,
    error: execution.error,
    cleanupErrors: execution.cleanupErrors,
  };
}
