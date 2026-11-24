import type { Role } from '../api/schemas';

/** 九大领域状态（统一覆盖执行态与业务判定态）。 */
export const DOMAIN_STATUSES = [
  'running',
  'completed',
  'interrupted',
  'pending',
  'passed',
  'failed',
  'approved',
  'rejected',
  'unknown',
] as const;

export type DomainStatus = (typeof DOMAIN_STATUSES)[number];

/** 五套高对比度语义色阶。 */
export type SemanticTone =
  'info' | 'success' | 'danger' | 'warning' | 'neutral';

/** 显式区分执行状态与业务判定。 */
export type StatusCategory = 'execution' | 'judgment';

export interface StatusPresentation {
  readonly status: DomainStatus;
  readonly tone: SemanticTone;
  readonly label: string;
  readonly category: StatusCategory;
  readonly categoryLabel: string;
}

const STATUS_CATEGORY_LABELS: Readonly<Record<StatusCategory, string>> = {
  execution: '执行状态',
  judgment: '业务判定',
};

const STATUS_TABLE: Readonly<
  Record<
    DomainStatus,
    {
      readonly tone: SemanticTone;
      readonly label: string;
      readonly category: StatusCategory;
    }
  >
> = {
  running: {
    tone: 'info',
    label: '运行中',
    category: 'execution',
  },
  completed: {
    tone: 'success',
    label: '已完成',
    category: 'execution',
  },
  interrupted: {
    tone: 'warning',
    label: '已中断',
    category: 'execution',
  },
  pending: {
    tone: 'neutral',
    label: '待执行',
    category: 'execution',
  },
  passed: {
    tone: 'success',
    label: '通过',
    category: 'judgment',
  },
  failed: {
    tone: 'danger',
    label: '失败',
    category: 'judgment',
  },
  approved: {
    tone: 'success',
    label: '批准',
    category: 'judgment',
  },
  rejected: {
    tone: 'danger',
    label: '拒绝',
    category: 'judgment',
  },
  unknown: {
    tone: 'neutral',
    label: '未知',
    category: 'judgment',
  },
};

const DOMAIN_STATUS_SET: ReadonlySet<string> = new Set(DOMAIN_STATUSES);

/** 判断字符串是否属于九大领域状态。 */
export function isDomainStatus(value: string): value is DomainStatus {
  return DOMAIN_STATUS_SET.has(value);
}

/** 将外部任意状态值安全归一为九大领域状态（缺失或未知值兜底为 unknown）。 */
export function normalizeDomainStatus(
  raw: string | null | undefined,
): DomainStatus {
  if (typeof raw !== 'string') return 'unknown';
  const normalized = raw.trim().toLowerCase();
  return isDomainStatus(normalized) ? normalized : 'unknown';
}

/** 获取领域状态的确定性色阶、中文文案及执行/判定分类。 */
export function getStatusPresentation(
  raw: string | null | undefined,
  categoryOverride?: StatusCategory,
): StatusPresentation {
  const status = normalizeDomainStatus(raw);
  const entry = STATUS_TABLE[status];
  const category = categoryOverride ?? entry.category;
  return {
    status,
    tone: entry.tone,
    label: entry.label,
    category,
    categoryLabel: STATUS_CATEGORY_LABELS[category],
  };
}

/** 获取领域状态的五套语义色阶之一。 */
export function getStatusTone(raw: string | null | undefined): SemanticTone {
  return getStatusPresentation(raw).tone;
}

/** 获取领域状态的中文展示文案。 */
export function getStatusLabel(raw: string | null | undefined): string {
  return getStatusPresentation(raw).label;
}

/** 判断领域状态是否表达失败、打回或中断等需要关注的异常态。 */
export function isAttentionStatus(status: DomainStatus): boolean {
  switch (status) {
    case 'failed':
    case 'rejected':
    case 'interrupted':
      return true;
    case 'running':
    case 'completed':
    case 'pending':
    case 'passed':
    case 'approved':
    case 'unknown':
      return false;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

export type StageKind = 'role' | 'program';

export interface StageMeta {
  readonly key: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly kind: StageKind;
  readonly description: string;
}

export type KnownStageKey =
  Role | 'review-base' | 'quality' | 'implementation-commit' | 'acceptance';

const STAGE_META_TABLE: Readonly<Record<KnownStageKey, StageMeta>> = {
  scout: {
    key: 'scout',
    label: '调查 Scout',
    shortLabel: 'Scout',
    kind: 'role',
    description: '调查问题并记录可核查依据',
  },
  planner: {
    key: 'planner',
    label: '规划 Planner',
    shortLabel: 'Planner',
    kind: 'role',
    description: '规划规格并发布 GitHub issue',
  },
  decomposer: {
    key: 'decomposer',
    label: '拆解 Decomposer',
    shortLabel: 'Decomposer',
    kind: 'role',
    description: '拆分任务并建立依赖关系',
  },
  'review-base': {
    key: 'review-base',
    label: '审查基准',
    shortLabel: '基准',
    kind: 'program',
    description: '固定累计改动的审查基准',
  },
  builder: {
    key: 'builder',
    label: '实现 Builder',
    shortLabel: 'Builder',
    kind: 'role',
    description: '实施规格、更新文档并验证改动',
  },
  quality: {
    key: 'quality',
    label: '质量检查',
    shortLabel: '质检',
    kind: 'program',
    description: '执行项目配置中的整组检查',
  },
  'implementation-commit': {
    key: 'implementation-commit',
    label: '待审提交',
    shortLabel: '提交',
    kind: 'program',
    description: '提交本轮实现与相关文档',
  },
  reviewer: {
    key: 'reviewer',
    label: '独立审查',
    shortLabel: 'Reviewer',
    kind: 'role',
    description: '独立审查 Standards 与 Spec',
  },
  acceptance: {
    key: 'acceptance',
    label: '实现验收',
    shortLabel: '验收',
    kind: 'program',
    description: '记录检查与审查后的实现验收',
  },
  retro: {
    key: 'retro',
    label: '复盘 Retro',
    shortLabel: 'Retro',
    kind: 'role',
    description: '只读调查会话并输出复盘报告',
  },
};

export const CANONICAL_STAGE_ORDER: readonly KnownStageKey[] = [
  'scout',
  'planner',
  'decomposer',
  'review-base',
  'builder',
  'quality',
  'implementation-commit',
  'reviewer',
  'acceptance',
  'retro',
];

const ROLE_STAGE_KEYS: ReadonlySet<string> = new Set<Role>([
  'planner',
  'decomposer',
  'builder',
  'reviewer',
  'scout',
  'retro',
]);

/** 判断阶段或键值是否对应智能体角色调用。 */
export function isRoleStage(key: string): key is Role {
  return ROLE_STAGE_KEYS.has(key);
}

function isKnownStageKey(key: string): key is KnownStageKey {
  return Object.hasOwn(STAGE_META_TABLE, key);
}

/** 获取阶段或角色的中文展示元信息；未知阶段保留原键值。 */
export function getStageMeta(key: string): StageMeta {
  if (isKnownStageKey(key)) {
    return STAGE_META_TABLE[key];
  }
  return {
    key,
    label: key,
    shortLabel: key,
    kind: 'program',
    description: key,
  };
}

/** 获取阶段或角色的中文展示标题。 */
export function getStageLabel(key: string): string {
  return getStageMeta(key).label;
}
