import type { WorkflowValue } from '../../workflow-contract.js';
import { runLogFiles } from '../runs/index.js';
import type {
  RunDetails,
  RunExecutionResult,
  RunProgress,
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
          `资源冲突：${conflict.requested.resourceKind} ${conflict.requested.resourceKey}；占用运行=${conflict.occupancy.runId}；宿主记录=#${conflict.occupancy.hostProcessId}`,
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
      `本次阶段：${phases.filter((phase) => phase.status === 'success').length}/${phases.length} 成功；模型调用：0；用量/成本：无模型调用`,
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
      `保留占用：${result.finish?.status === 'retained' ? result.finish.reason : '结束事务未完成'}`,
    );
  console.log(`查询：sofa runs show ${result.runId}
日志：sofa runs logs ${result.runId}`);
  return committed &&
    result.closure?.childrenExited &&
    !result.cleanupErrors.length
    ? result.exitCode
    : 1;
}
