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
    surface: 'bg-info-pill-bg border-transparent text-info-text',
    badge: 'border-info-border bg-info-bg text-info-text',
    panel: 'border-info-border bg-info-bg',
    icon: 'bg-info-pill-bg text-info-text border-info-border',
    matrixCell:
      'bg-info-bg border-info-border text-ink-primary hover:brightness-[0.98]',
  },
  success: {
    dot: 'bg-success-solid',
    surface: 'bg-success-pill-bg border-transparent text-success-text',
    badge: 'border-success-border bg-success-bg text-success-text',
    panel: 'border-success-border bg-success-bg',
    icon: 'bg-success-pill-bg text-success-text border-success-border',
    matrixCell:
      'bg-success-bg border-success-border text-ink-primary hover:brightness-[0.98]',
  },
  danger: {
    dot: 'bg-danger-solid',
    surface: 'bg-danger-pill-bg border-transparent text-danger-text',
    badge: 'border-danger-alert-border bg-danger-pill-bg text-danger-text',
    panel:
      'border-danger-alert-border border-l-[3px] border-l-danger-solid bg-danger-soft',
    icon: 'bg-danger-pill-bg text-danger-text border-danger-alert-border',
    matrixCell:
      'bg-danger-bg border-danger-border text-ink-primary hover:brightness-[0.98]',
  },
  warning: {
    dot: 'bg-warning-solid',
    surface: 'bg-warning-pill-bg border-transparent text-warning-text',
    badge: 'border-warning-border bg-warning-pill-bg text-warning-text',
    panel: 'border-warning-border bg-warning-bg',
    icon: 'bg-warning-pill-bg text-warning-text border-warning-border',
    matrixCell:
      'bg-warning-bg border-warning-border text-ink-primary hover:brightness-[0.98]',
  },
  neutral: {
    dot: 'bg-neutral-solid',
    surface: 'bg-neutral-pill-bg border-transparent text-neutral-text',
    badge: 'border-border-default bg-surface-muted text-ink-secondary',
    panel: 'border-border-default bg-surface',
    icon: 'bg-surface-inset text-ink-secondary border-border-default',
    matrixCell:
      'bg-neutral-bg border-neutral-border text-ink-primary hover:bg-surface-inset',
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
    return 'bg-neutral-pill-bg border-dashed border-border-default text-ink-secondary';
  }
  if (status === 'interrupted') {
    return 'bg-warning-pill-bg border-dashed border-warning-border text-warning-text';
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
    return 'bg-warning-bg border-dashed border-warning-border text-ink-primary hover:brightness-[0.98]';
  }
  if (status === 'unknown') {
    return 'bg-surface border-dashed border-border-strong text-ink-secondary hover:bg-surface-muted';
  }
  return TONE_STYLE_MAP[tone].matrixCell;
}
