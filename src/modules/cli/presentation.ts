import type { WorkflowValue } from '../../workflow-contract.js';
import { runLogFiles, runAgentSummary } from '../runs/index.js';
import type {
  RunDetails,
  RunExecutionResult,
  RunProgress,
  RunAgentCallDetails,
} from '../runs/index.js';

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? '未知';
}
function object(value: WorkflowValue): {
  readonly [key: string]: WorkflowValue;
} {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return {};
  // 已排除数组，剩下的 WorkflowValue 对象仅有字符串键。
  return value as { readonly [key: string]: WorkflowValue };
}
function phaseSummary(phase: RunDetails['phases'][number]): void {
  console.log(
    `阶段 #${phase.sequence} ${phase.info.kind}/${phase.info.name}：${phase.status}（宿主 #${phase.hostProcessId}）`,
  );
  console.log(`  ${phase.info.description}；owner=${phase.info.owner}`);
  if (phase.error !== null) console.log(`  错误：${json(phase.error)}`);
}
function checkSummary(
  check: RunDetails['checks'][number]['check'],
  detailed = false,
): void {
  console.log(
    `检查 ${check.name} #${check.id}：${check.status}；退出码=${check.exitCode ?? '未知'}；信号=${check.signal ?? '无记录'}；耗时=${check.durationSeconds === null ? '未知' : check.durationSeconds.toFixed(3) + 's'}`,
  );
  console.log(`  argv=${JSON.stringify(check.argv)}
  cwd=${check.cwd}`);
  console.log(`  stdout=${check.stdoutPath}
  stderr=${check.stderrPath}；日志${check.logsComplete ? '完整' : '未确认完整'}`);
  if (detailed) {
    console.log(
      `  宿主记录：#${check.hostProcessId}；进程记录：${check.processRecordId === null ? '未记录' : '#' + check.processRecordId}`,
    );
    if (check.processResult !== null)
      console.log(`  进程结果：${json(check.processResult)}`);
    if (check.error !== null) console.log(`  检查错误：${json(check.error)}`);
    if (check.cleanupErrors.length)
      console.log(`  检查收尾错误：${json(check.cleanupErrors)}`);
  }
}
function commandSummary(
  command: RunDetails['workspaceCommands'][number],
): void {
  const details = object(command.details),
    result = object(details.result ?? null);
  console.log(
    `工作区命令 #${command.id}（宿主 #${command.hostProcessId}）：${JSON.stringify([details.file, details.args])}`,
  );
  console.log(
    `  cwd=${typeof details.cwd === 'string' ? details.cwd : '未知'}；结果=${typeof result.status === 'string' ? result.status : '未知'}；退出码=${typeof result.exitCode === 'number' ? result.exitCode : '未知'}；信号=${typeof result.signal === 'string' ? result.signal : '无记录'}；中断原因=${typeof result.stopReason === 'string' ? result.stopReason : '无记录'}`,
  );
  console.log(`  stdout=${command.stdoutPath}
  stderr=${command.stderrPath}`);
  if (details.cause != null) console.log(`  错误：${json(details.cause)}`);
  if (Array.isArray(result.errors) && result.errors.length)
    console.log(`  进程收尾错误：${json(result.errors)}`);
}
function agentSummary(call: RunAgentCallDetails['call']): void {
  console.log(
    `角色调用 #${call.id} ${call.role}：${call.status}（宿主 #${call.hostProcessId}）；模型=${call.model}；事实${call.evidenceComplete ? '完整' : '未确认完整'}`,
  );
  console.log(
    `  本机输出=${call.directory}/output.json；报告目录=${call.directory}/reports`,
  );
  if (call.error !== null) console.log(`  调用错误：${json(call.error)}`);
  if (call.cleanupErrors.length)
    console.log(`  调用收尾错误：${json(call.cleanupErrors)}`);
}
function usageSummary(details: RunDetails, hostProcessId?: number): string {
  const summary = runAgentSummary(details, hostProcessId);
  if (!summary.calls) return '模型调用：0；用量/成本：无模型调用';
  return `模型调用：${summary.calls}；turn：${summary.turns}；父用量：${summary.usage.parentTokens} tokens（未知 turn：${summary.usage.unknownParentTurns}）；子用量：${summary.usage.childTokens} tokens（未知 thread：${summary.usage.unknownChildThreads}）；成本：未知`;
}
export function presentProgress(progress: RunProgress): void {
  switch (progress.kind) {
    case 'started':
      console.log(`运行已开始：${progress.runId}（宿主 #${progress.hostProcessId}）
执行工作树：${progress.context.workspacePath}
本机资料：${progress.context.dataPath}
取消宽限：${progress.context.cancelGraceMs ?? '未知'}ms`);
      break;
    case 'phase':
      phaseSummary(progress.phase);
      break;
    case 'check':
      checkSummary(progress.check);
      break;
    case 'agent-call':
      console.log(
        `阶段记录 #${progress.phaseId} → 角色调用 #${progress.call.id}`,
      );
      agentSummary(progress.call);
      break;
    case 'log':
      console.log(
        `日志${progress.phaseId === null ? '' : `（阶段 #${progress.phaseId}）`}：${json(progress.payload)}`,
      );
      break;
    case 'workspace-command':
      commandSummary(progress.command);
      break;
  }
}
export function presentDetails(details: RunDetails): void {
  const run = details.run;
  console.log(`运行：${run.runId}
状态：${run.status}
工作流：${run.workflow}
项目：${run.projectId}
执行工作树：${run.workspacePath}
宿主记录：#${run.hostProcessId}
开始：${run.startedAt}
结束：${run.endedAt ?? '未记录'}
原因：${run.reason ?? '无记录'}`);
  console.log(
    '状态来自持久记录；running 或未记录退出不证明操作系统进程仍存活。',
  );
  if (details.delivery.checkpoint) {
    const delivery = details.delivery.checkpoint;
    console.log(
      `交付检查点：${delivery.status}；规格=${delivery.specPath}；版本=${delivery.checkpoint.version}；修复=${delivery.checkpoint.repairs}/3；补验=${delivery.checkpoint.verifications}/2`,
    );
    if (delivery.facts.recovery) {
      const recovery = delivery.facts.recovery;
      console.log(
        `  恢复来源：${recovery.sourceRunId}；模式=${recovery.mode}；历史=${recovery.history.join(' → ')}`,
      );
    }
    console.log(
      `  实施调用=${delivery.facts.buildCallId ?? '无'}；评审调用=${delivery.facts.reviewCallId ?? '无'}；检查记录=${delivery.facts.checkIds.join('、') || '无'}`,
    );
    if (delivery.error) console.log(`  停止原因：${delivery.error}`);
  }
  for (const review of details.delivery.reviews)
    console.log(
      `宿主评审回执 #${review.id}：${review.contents.decision.action}；评审基线=${review.baseline}；${review.receiptPath}；${review.contents.decision.reason}`,
    );
  for (const publication of details.delivery.publications)
    console.log(
      `交付发布：${publication.executionId}；进度=${publication.state}；结束同步=${publication.finishState}；实施提交=${publication.commitSha ?? '未保存'}；同步提交=${publication.projectionCommitSha ?? '未保存'}；正式报告=${publication.contents.context.documentPath}；错误=${publication.error ?? '无'}`,
    );
  for (const acceptance of details.delivery.acceptances)
    console.log(
      `范围验收 #${acceptance.id}：整个规格 ${acceptance.specPath}；${acceptance.accepted ? '通过' : '未验收'}；评审基线=${acceptance.baseline}`,
    );
  for (const context of details.contexts)
    console.log(
      `执行快照（宿主 #${context.hostProcessId}）：${json(context.snapshot)}`,
    );
  for (const phase of details.phases) {
    phaseSummary(phase);
    if (phase.result !== null) console.log(`  结果：${json(phase.result)}`);
  }
  for (const link of details.checks) {
    console.log(`阶段记录 #${link.phaseId} → 检查 #${link.checkId}`);
    checkSummary(link.check, true);
  }
  for (const detail of [...details.agentCalls, ...details.unlinkedAgentCalls]) {
    console.log(
      `阶段记录 ${detail.phaseId === null ? '关联未知' : '#' + detail.phaseId} → 角色调用 #${detail.call.id}`,
    );
    agentSummary(detail.call);
    if (detail.call.output !== null)
      console.log(`  业务输出：${json(detail.call.output)}`);
    for (const output of detail.outputs)
      console.log(
        `  输出校验 #${output.id}：${output.valid ? '结构有效' : '结构无效'}；错误=${json(output.error)}；gates=${json(output.gates)}`,
      );
  }
  for (const spec of details.specifications) {
    console.log(
      `规格登记 #${spec.id}：${spec.specPath}；revision=${spec.revision}；planner=${spec.plannerStatus}；进度=${spec.state}；调用=#${spec.callId}；工作树=${spec.workspacePath}`,
    );
    console.log(`  内容 SHA-256：${spec.sha256}`);
    if (spec.error !== null) console.log(`  登记错误：${spec.error}`);
  }
  for (const taskSet of details.decompositions) {
    console.log(
      `任务集合登记 #${taskSet.id}：${taskSet.ticketSetPath}；revision=${taskSet.revision}；规格=${taskSet.specPath}（revision=${taskSet.specRevision}）；decomposer=success/ready；进度=${taskSet.state}；调用=#${taskSet.callId}；工作树=${taskSet.workspacePath}`,
    );
    console.log(`  规格 SHA-256：${taskSet.specSha256}`);
    for (const task of taskSet.tasks)
      console.log(
        `  任务 ${task.id}：${task.path}；revision=${task.revision}；前置任务=${task.blockedBy.join('、') || '无'}`,
      );
    if (taskSet.error !== null) console.log(`  登记错误：${taskSet.error}`);
  }
  for (const thread of details.agentThreads)
    console.log(
      `thread 映射 #${thread.id} ${thread.role}：${thread.threadId ?? '未知'}；状态=${thread.state}；最近调用=#${thread.callId}；最近 turn=${thread.lastTurnId ?? '未知'}；runtime=${thread.executablePath ?? '未知'} ${thread.runtimeVersion ?? '未知'}`,
    );
  console.log(`累计${usageSummary(details)}`);
  for (const command of details.workspaceCommands) commandSummary(command);
  for (const record of details.processes) {
    console.log(
      `进程 #${record.id} ${record.kind}：PID=${record.pid}；宿主=${record.hostProcessId ?? '自身'}；启动标记=${record.startMarker ?? '未知'}；开始=${record.startedAt}；退出=${record.endedAt ?? '未记录'}；退出码=${record.exitCode ?? '未知'}；信号=${record.signal ?? '无记录'}`,
    );
    console.log(`  ${record.command}`);
  }
  presentEvents(details);
}
export function presentEvents(details: RunDetails): void {
  for (const event of details.events)
    console.log(
      `事件 #${event.id} ${event.recordedAt}（宿主 #${event.hostProcessId}）：${event.kind} ${event.status}${event.reason ? '；' + event.reason : ''}`,
    );
  for (const diagnostic of details.diagnostics)
    console.log(
      `诊断 #${diagnostic.id}（宿主 #${diagnostic.hostProcessId}，阶段 ${diagnostic.phaseId ?? '无'}）${diagnostic.kind}/${diagnostic.location}：${json(diagnostic.error)}`,
    );
  for (const { call, turns } of [
    ...details.agentCalls,
    ...details.unlinkedAgentCalls,
  ])
    for (const turn of turns) {
      const result = object(turn.result);
      console.log(
        `角色 ${call.role} 调用 #${call.id} turn #${turn.sequence} ${turn.purpose}：${typeof result.status === 'string' ? result.status : '未记录终态'}；thread=${typeof result.threadId === 'string' ? result.threadId : '未知'}；turn=${typeof result.turnId === 'string' ? result.turnId : '未知'}；实际协议终态=${json(result.terminalStatus ?? null)}`,
      );
      console.log(
        `  归属用量（${typeof result.usageSource === 'string' ? result.usageSource : 'unknown'}）：${json(result.attributedUsage ?? null)}；委派=${json(result.delegation ?? null)}`,
      );
      if (Array.isArray(result.events))
        for (const event of result.events)
          console.log(`  Codex 事件：${json(event)}`);
      if (result.error != null)
        console.log(`  runtime 错误：${json(result.error)}`);
      if (Array.isArray(result.cleanupErrors) && result.cleanupErrors.length)
        console.log(`  runtime 收尾错误：${json(result.cleanupErrors)}`);
    }
  for (const file of runLogFiles(details))
    console.log(
      `日志引用（宿主 #${file.hostProcessId}）：${file.source}；${file.complete ? '已完成' : '未确认完整'}；${file.path}`,
    );
}
export function presentResult(
  result: RunExecutionResult,
  details: RunDetails | undefined,
): number {
  for (const error of result.cleanupErrors) console.error('收尾错误：', error);
  if (result.status === 'not-started') {
    if (result.admission.status === 'rejected')
      console.error(`运行准入拒绝：${result.admission.reason}`);
    else
      for (const conflict of result.admission.conflicts)
        console.error(
          `资源冲突：${conflict.requested.resourceKind} ${conflict.requested.resourceKey}；占用运行=${conflict.occupancy?.runId ?? '未知'}；宿主记录=#${conflict.occupancy?.hostProcessId ?? '未知'}`,
        );
    return result.cleanupErrors.length ? 1 : 2;
  }
  const committed =
    result.finish?.status === 'finished' ||
    result.finish?.status === 'already-finished';
  console.log(
    `运行结果：${result.runId} ${committed ? result.finish.run.status : '最终结果未提交'}${committed ? '' : '；提议=' + result.outcome.status}`,
  );
  if (details) {
    const phases = details.phases.filter(
      (phase) => phase.hostProcessId === result.hostProcessId,
    );
    console.log(
      `本次阶段：${phases.filter((phase) => phase.status === 'success').length}/${phases.length} 成功；${usageSummary(details, result.hostProcessId)}`,
    );
    console.log(
      `运行记录：${details.run.runId}；本机资料：${details.contexts.find((context) => context.hostProcessId === result.hostProcessId)?.snapshot.dataPath ?? '未知'}`,
    );
  }
  if (result.error !== null) console.error('执行错误：', result.error);
  else if (result.outcome.reason !== null)
    console.log(`原因：${result.outcome.reason}`);
  if (!committed)
    console.error(
      `最终结果未保存：${result.finish?.status === 'retained' ? result.finish.reason : '结束事务未完成'}`,
    );
  console.log(`查询：sofa runs show ${result.runId}
日志：sofa runs logs ${result.runId}`);
  return committed &&
    result.closure?.cleanupComplete &&
    !result.cleanupErrors.length
    ? result.exitCode
    : 1;
}
