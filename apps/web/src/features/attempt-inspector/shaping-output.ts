import {
  acceptanceStageResultSchema,
  implementationCommitResultSchema,
  qualityStageResultSchema,
  reviewBaseResultSchema,
} from '../../api';
import type {
  AgentRecord,
  AttemptDetailResponse,
  CommandDetail,
  CommandId,
  QualityCheckItem,
  RunDetail,
} from '../../api';
import {
  EXPLICIT_UNKNOWN,
  asRecord,
  getRoundGateStages,
  getStatusLabel,
  getStatusTone,
  isRoleStage,
  nonEmptyString,
  shortSha,
} from '../../domain';
import type {
  GenericKeyValueEntry,
  OutputResultViewModel,
  OutputTabViewModel,
  QualityCheckViewModel,
  ReviewAxisViewModel,
  RoundGateStageViewModel,
} from './contracts';
import { resolveAgentRecord } from './shaping-agent';

function resolveQualityCommandId(
  check: QualityCheckItem,
  index: number,
  commands: readonly CommandDetail[],
  usedCommandIds: Set<CommandId>,
): CommandId | null {
  if (check.stdout) {
    const byStdout = commands.find((cmd) => cmd.stdout === check.stdout);
    if (byStdout) {
      usedCommandIds.add(byStdout.id);
      return byStdout.id;
    }
  }
  if (check.stderr) {
    const byStderr = commands.find((cmd) => cmd.stderr === check.stderr);
    if (byStderr) {
      usedCommandIds.add(byStderr.id);
      return byStderr.id;
    }
  }
  const byIndex = commands[index];
  if (
    byIndex &&
    byIndex.name === check.name &&
    !usedCommandIds.has(byIndex.id)
  ) {
    usedCommandIds.add(byIndex.id);
    return byIndex.id;
  }
  const byName = commands.find(
    (cmd) => cmd.name === check.name && !usedCommandIds.has(cmd.id),
  );
  if (byName) {
    usedCommandIds.add(byName.id);
    return byName.id;
  }
  return null;
}

function shapeGenericEntries(value: unknown): GenericKeyValueEntry[] {
  const record = asRecord(value);
  if (!record) return [];
  return Object.entries(record).map(([key, item]) => {
    let valuePreview: string;
    if (item === null || item === undefined) {
      valuePreview = EXPLICIT_UNKNOWN;
    } else if (typeof item === 'string') {
      valuePreview = item.length > 160 ? `${item.slice(0, 160)}…` : item;
    } else if (typeof item === 'number' || typeof item === 'boolean') {
      valuePreview = String(item);
    } else if (Array.isArray(item)) {
      valuePreview = `[数组 · ${item.length} 项]`;
    } else {
      const serialized = JSON.stringify(item);
      valuePreview =
        serialized.length > 160 ? `${serialized.slice(0, 160)}…` : serialized;
    }
    return { key, valuePreview };
  });
}

function shapeOutputResult({
  detail,
  agentRecord,
  reviewReportExpanded,
  retroReportExpanded,
}: {
  readonly detail: AttemptDetailResponse;
  readonly agentRecord: AgentRecord | null;
  readonly reviewReportExpanded: {
    readonly standards: boolean;
    readonly spec: boolean;
  };
  readonly retroReportExpanded: boolean;
}): OutputResultViewModel {
  const { stage, attempt } = detail;
  const isRunning = attempt.status === 'running' || stage.status === 'running';
  const canNavigateToEvents =
    isRoleStage(stage.key) || attempt.status === 'running';
  const canNavigateToLogs = attempt.commands.length > 0;

  if (attempt.result === null || attempt.result === undefined) {
    if (isRunning) {
      return {
        kind: 'running-empty',
        canNavigateToEvents,
        canNavigateToLogs,
      };
    }
    return {
      kind: 'unknown-result',
      isEmpty: true,
      entries: [],
    };
  }

  if (agentRecord) {
    if (agentRecord.result === null) {
      if (isRunning) {
        return {
          kind: 'running-empty',
          canNavigateToEvents,
          canNavigateToLogs,
        };
      }
      return {
        kind: 'unknown-result',
        isEmpty: false,
        entries: shapeGenericEntries(attempt.result),
      };
    }

    const roleData = agentRecord.result;
    switch (roleData.role) {
      case 'reviewer': {
        const buildAxis = (
          axisKey: 'standards' | 'spec',
        ): ReviewAxisViewModel => {
          const axis = roleData[axisKey];
          return {
            key: axisKey,
            label:
              axisKey === 'standards' ? 'Standards（规范）' : 'Spec（规格）',
            summary: axis.summary,
            report: axis.report,
            findings: axis.findings,
            blockingCount: axis.findings.filter((item) => item.blocking).length,
            reportExpanded: reviewReportExpanded[axisKey],
          };
        };
        const status = roleData.approved ? 'approved' : 'rejected';
        return {
          kind: 'reviewer',
          approved: roleData.approved,
          statusTone: getStatusTone(status),
          statusLabel: getStatusLabel(status),
          summary: roleData.summary,
          standards: buildAxis('standards'),
          spec: buildAxis('spec'),
        };
      }
      case 'retro':
        return {
          kind: 'retro',
          report: roleData.report,
          reportExpanded: retroReportExpanded,
        };
      case 'builder':
        return {
          kind: 'builder',
          summary: roleData.summary,
          commitMessage: roleData.commitMessage,
          scopeExtensions: roleData.scopeExtensions,
          remainingIssues: roleData.remainingIssues,
          protectionChecked: agentRecord.protection.checked,
          violations: agentRecord.protection.violations,
          hasViolations: agentRecord.protection.violations.length > 0,
        };
      case 'planner':
        return {
          kind: 'planner',
          summary: roleData.summary,
          issue: roleData.issue,
        };
      case 'decomposer':
        return {
          kind: 'decomposer',
          summary: roleData.summary,
          tasks: roleData.tasks,
        };
      case 'scout':
        return {
          kind: 'scout',
          summary: roleData.summary,
          findings: roleData.findings,
        };
      default: {
        const _exhaustive: never = roleData;
        return _exhaustive;
      }
    }
  }

  if (stage.key === 'quality') {
    const parsedQuality = qualityStageResultSchema.safeParse(attempt.result);
    if (parsedQuality.success) {
      const data = parsedQuality.data;
      const usedCommandIds = new Set<CommandId>();
      const checks: QualityCheckViewModel[] = data.checks.map((item, index) => {
        const passed =
          typeof item.passed === 'boolean'
            ? item.passed
            : item.result.exitCode === 0 && item.result.exitObserved !== false;
        const checkStatus = passed ? 'passed' : 'failed';
        return {
          name: item.name,
          passed,
          status: item.result.status,
          statusTone: getStatusTone(checkStatus),
          statusLabel: getStatusLabel(checkStatus),
          exitCode: item.result.exitCode,
          exitObserved: item.result.exitObserved,
          outputComplete: item.result.outputComplete,
          error: nonEmptyString(item.result.error),
          commandId: resolveQualityCommandId(
            item,
            index,
            attempt.commands,
            usedCommandIds,
          ),
        };
      });
      const overallStatus =
        data.passed === true
          ? 'passed'
          : data.passed === false
            ? 'failed'
            : isRunning
              ? 'running'
              : 'unknown';
      return {
        kind: 'quality',
        passed: data.passed,
        statusTone: getStatusTone(overallStatus),
        statusLabel: getStatusLabel(overallStatus),
        evidence: nonEmptyString(data.evidence),
        simulated: data.simulated === true,
        checks,
      };
    }
  }

  if (stage.key === 'implementation-commit') {
    const parsedCommit = implementationCommitResultSchema.safeParse(
      attempt.result,
    );
    if (parsedCommit.success) {
      const data = parsedCommit.data;
      const commitSha =
        data.status === 'committed'
          ? nonEmptyString(data.commit)
          : nonEmptyString(data.head);
      return {
        kind: 'implementation-commit',
        status: data.status,
        statusLabel: data.status === 'committed' ? '已提交' : '无改动',
        commitSha,
        shortCommitSha: commitSha ? shortSha(commitSha) : null,
        files: data.files,
      };
    }
  }

  if (stage.key === 'review-base') {
    const parsedBase = reviewBaseResultSchema.safeParse(attempt.result);
    if (parsedBase.success) {
      return {
        kind: 'review-base',
        sha: parsedBase.data.sha,
        shortSha: shortSha(parsedBase.data.sha),
      };
    }
  }

  if (stage.key === 'acceptance') {
    const parsedAcceptance = acceptanceStageResultSchema.safeParse(
      attempt.result,
    );
    if (parsedAcceptance.success) {
      const acc = parsedAcceptance.data.acceptance;
      return {
        kind: 'acceptance',
        acceptance: acc,
        statusTone: getStatusTone(acc),
        statusLabel: getStatusLabel(acc),
        simulated: parsedAcceptance.data.simulated === true,
      };
    }
  }

  return {
    kind: 'unknown-result',
    isEmpty: false,
    entries: shapeGenericEntries(attempt.result),
  };
}

function shapeRoundGateStages(
  detail: AttemptDetailResponse,
  runDetail: RunDetail | null,
): RoundGateStageViewModel[] {
  if (!runDetail) return [];
  return getRoundGateStages(runDetail, detail.stage.round).map((gate) => ({
    stageId: gate.stageId,
    key: gate.key,
    label: gate.label,
    round: gate.round,
    status: gate.status,
    statusTone: getStatusTone(gate.status),
    statusLabel: getStatusLabel(gate.status),
    targetAttemptId: gate.targetAttemptId,
    attemptCount: gate.attemptCount,
    isCurrentStage: gate.stageId === detail.stage.id,
  }));
}

/** 构造 Tab 1「产出与证据」ViewModel（含同轮门禁关联条）。 */
export function shapeOutputTab({
  detail,
  runDetail,
  agentRecord,
  reviewReportExpanded,
  retroReportExpanded,
}: {
  readonly detail: AttemptDetailResponse;
  readonly runDetail: RunDetail | null;
  readonly agentRecord?: AgentRecord | null;
  readonly reviewReportExpanded: {
    readonly standards: boolean;
    readonly spec: boolean;
  };
  readonly retroReportExpanded: boolean;
}): OutputTabViewModel {
  const resolvedAgentRecord = resolveAgentRecord(detail, agentRecord);
  const result = shapeOutputResult({
    detail,
    agentRecord: resolvedAgentRecord,
    reviewReportExpanded,
    retroReportExpanded,
  });
  const gateStages = shapeRoundGateStages(detail, runDetail);
  return {
    ...result,
    gateStages,
  };
}
