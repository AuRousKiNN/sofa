import type { DomainStatus, SemanticTone } from '../domain';

export interface ToneStyleTokens {
  readonly dot: string;
  readonly surface: string;
  readonly badge: string;
  readonly panel: string;
  readonly icon: string;
  readonly matrixCell: string;
}

export const TONE_STYLE_MAP = {
  info: {
    dot: 'bg-info-solid',
    surface: 'bg-info-bg border-info-border text-info-text',
    badge: 'border-info-border bg-info-bg text-info-text',
    panel: 'border-info-border bg-info-bg/50',
    icon: 'bg-info-bg text-info-text border-info-border',
    matrixCell:
      'bg-info-bg border-info-border text-info-text hover:bg-info-bg/80',
  },
  success: {
    dot: 'bg-success-solid',
    surface: 'bg-success-bg border-success-border text-success-text',
    badge: 'border-success-border bg-success-bg text-success-text',
    panel: 'border-success-border bg-success-bg/50',
    icon: 'bg-success-bg text-success-text border-success-border',
    matrixCell:
      'bg-success-bg border-success-border text-success-text hover:bg-success-bg/80',
  },
  danger: {
    dot: 'bg-danger-solid',
    surface: 'bg-danger-bg border-danger-border text-danger-text',
    badge: 'border-danger-border bg-danger-bg text-danger-text',
    panel:
      'border-danger-border border-l-[3px] border-l-danger-solid bg-danger-bg/50',
    icon: 'bg-danger-bg text-danger-text border-danger-border',
    matrixCell:
      'bg-danger-bg border-danger-border text-danger-text hover:bg-danger-bg/80',
  },
  warning: {
    dot: 'bg-warning-solid',
    surface: 'bg-warning-bg border-warning-border text-warning-text',
    badge: 'border-warning-border bg-warning-bg text-warning-text',
    panel: 'border-warning-border bg-warning-bg/60',
    icon: 'bg-warning-bg text-warning-text border-warning-border',
    matrixCell:
      'bg-warning-bg border-warning-border text-warning-text hover:bg-warning-bg/80',
  },
  neutral: {
    dot: 'bg-neutral-solid',
    surface: 'bg-neutral-bg border-neutral-border text-neutral-text',
    badge: 'border-border-default bg-surface-inset text-ink-secondary',
    panel: 'border-border-subtle bg-surface',
    icon: 'bg-surface-inset text-ink-secondary border-border-default',
    matrixCell:
      'bg-neutral-bg border-neutral-border text-neutral-text hover:bg-surface-hover/70',
  },
} as const satisfies Record<SemanticTone, ToneStyleTokens>;

export function getToneDotClass(tone: SemanticTone): string {
  return TONE_STYLE_MAP[tone].dot;
}

export function getToneSurfaceClasses(
  tone: SemanticTone,
  status?: DomainStatus,
): string {
  if (status === 'unknown') {
    return 'bg-surface border-dashed border-border-strong text-ink-secondary';
  }
  if (status === 'interrupted') {
    return 'bg-warning-bg border-dashed border-warning-border text-warning-text';
  }
  return TONE_STYLE_MAP[tone].surface;
}

export function getToneBadgeClasses(tone: SemanticTone): string {
  return TONE_STYLE_MAP[tone].badge;
}

export function getTonePanelClasses(tone: SemanticTone): string {
  return TONE_STYLE_MAP[tone].panel;
}

export function getToneIconClasses(tone: SemanticTone): string {
  return TONE_STYLE_MAP[tone].icon;
}

export function getToneMatrixCellClasses(
  tone: SemanticTone,
  status?: DomainStatus,
): string {
  if (status === 'interrupted') {
    return 'bg-warning-bg border-dashed border-warning-border text-warning-text hover:bg-surface-hover/70';
  }
  if (status === 'unknown') {
    return 'bg-surface border-dashed border-border-strong text-ink-secondary hover:bg-surface-hover/50';
  }
  return TONE_STYLE_MAP[tone].matrixCell;
}
