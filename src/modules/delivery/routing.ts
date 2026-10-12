import type {
  DeliveryReviewOutput,
  DeliveryDecision,
  DeliveryCheckpoint,
  QualityCheckResult,
} from '../../workflow-contract.js';
import { reviewOutput } from './values.js';
const owners = {
  implementation: 'builder',
  test_implementation: 'builder',
  check_execution: 'quality',
  spec_conflict: 'planner',
  ticket_conflict: 'decomposer',
  environment: 'environment',
  manual_validation: 'human',
  external_regression: 'external',
  protocol_issue: 'external',
};
export function validateVerdict(
  input: unknown,
  previous: DeliveryReviewOutput | null,
): DeliveryReviewOutput {
  const review = reviewOutput(input);
  if (
    review.status !== 'success' ||
    !review.findings.length ||
    (review.approved ? review.blocking.length > 0 : !review.blocking.length)
  )
    throw new Error('评审结论与逐需求 findings 或结构化 blockers 不一致');
  if (
    new Set(review.findings.map((item) => item.requirement)).size !==
      review.findings.length ||
    new Set(review.blocking.map((item) => item.id)).size !==
      review.blocking.length ||
    new Set(review.requiredVerification.map((item) => item.id)).size !==
      review.requiredVerification.length
  )
    throw new Error('评审需求、blocker 或验证义务 ID 重复');
  const basis = new Set(review.blocking.flatMap((item) => item.basis));
  for (const item of review.findings)
    if (!item.met && (review.approved || !basis.has(item.requirement)))
      throw new Error('未满足需求必须有对应 blocker');
  for (const item of review.requiredVerification) {
    if (
      item.satisfied
        ? !item.evidence.length
        : review.approved || !basis.has(item.id)
    )
      throw new Error('验证义务必须提供证据或对应 blocker');
  }
  for (const item of review.blocking) {
    if (
      item.owner !== owners[item.kind] ||
      !item.basis.length ||
      !item.evidence.length
    )
      throw new Error('blocker 责任方、依据或证据无效');
    if (
      item.kind === 'check_execution' ? !item.checks.length : item.checks.length
    )
      throw new Error(
        '只有 check_execution 可指定已登记检查 ID，且至少指定一项',
      );
    if (
      item.kind === 'manual_validation' &&
      (!item.preconditions.trim() ||
        !item.steps.length ||
        !item.passCriteria.trim())
    )
      throw new Error('人工验证缺少前置条件、步骤或通过条件');
    if (item.invalidatedEvidence.length && !item.affectedTickets.length)
      throw new Error('失效集成证据必须指定受影响任务');
  }
  for (const item of previous?.findings ?? [])
    if (!review.findings.some((next) => next.requirement === item.requirement))
      throw new Error('后续评审丢失了既有需求');
  for (const item of previous?.requiredVerification ?? [])
    if (!review.requiredVerification.some((next) => next.id === item.id))
      throw new Error('后续评审丢失了既有验证义务');
  return review;
}
export function decide(
  review: DeliveryReviewOutput,
  state: DeliveryCheckpoint,
  checks: readonly QualityCheckResult[],
  available: readonly string[],
): Omit<DeliveryDecision, 'receiptPath'> {
  if (review.approved) {
    const missing = state.requiredChecks.filter(
      (name) => !checks.some((check) => check.name === name),
    );
    const failed = checks
      .filter((check) => !check.passed)
      .map((check) => check.name);
    if (missing.length || failed.length)
      return {
        action: 'handoff',
        owners: ['quality'],
        checks: [],
        reason: `必需检查缺失：${missing.join('、') || '无'}；未通过：${failed.join('、') || '无'}；评审批准不能覆盖检查失败`,
      };
    return {
      action: 'approve',
      owners: [],
      checks: [],
      reason: '本次全部必需检查通过，独立评审批准所有范围义务',
    };
  }
  const owners = [...new Set(review.blocking.map((item) => item.owner))];
  const checksToRun = [
    ...new Set(review.blocking.flatMap((item) => item.checks)),
  ].sort();
  const detail = review.blocking
    .map(
      (item) =>
        `${item.id} [${item.kind}/${item.owner}]：${item.description}；解除条件：${item.closure}；交接：${item.handoff}`,
    )
    .join('；');
  let reason = '';
  if (review.blocking.some((item) => item.kind === 'spec_conflict'))
    reason = '先由 planner 解决规格决策，再以新运行实施';
  else if (
    review.blocking.some(
      (item) =>
        !['implementation', 'test_implementation', 'check_execution'].includes(
          item.kind,
        ),
    )
  )
    reason = '由对应责任方解除阻塞';
  else if (checksToRun.some((name) => !available.includes(name)))
    reason = '请求的检查未登记或不适用；需要补齐质量配置';
  const repair = review.blocking.some((item) => item.owner === 'builder');
  if (!reason && repair && state.repairs >= 3)
    reason = '修复预算已耗尽（最多 3 轮）';
  if (!reason && checksToRun.length && state.verifications >= 2)
    reason = '补验预算已耗尽（最多 2 轮）';
  return {
    action: reason ? 'handoff' : repair ? 'repair' : 'verify',
    owners,
    checks: checksToRun,
    reason: (reason ? reason + '；' : '') + detail,
  };
}
