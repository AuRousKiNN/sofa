import type { ReactNode } from 'react';
import type { ProjectIdentity, ProjectKind } from '../../api';
import type { PollingStatus } from '../../state';

export type ProjectTypeLabel = '项目' | '路径';

export interface ProjectComboboxOption {
  readonly key: string;
  readonly kind: ProjectKind;
  readonly id: string;
  readonly label: string;
  readonly typeLabel: ProjectTypeLabel;
  readonly runCount: number;
  readonly selected: boolean;
  readonly href: string;
}

export interface ProjectComboboxGroup {
  readonly kind: ProjectKind;
  readonly label: '显式项目' | '按路径单列';
  readonly options: readonly ProjectComboboxOption[];
}

export interface CheckoutFilterOption {
  readonly checkout: string;
  readonly label: string;
  readonly fullPath: string;
  readonly runCount: number;
  readonly selected: boolean;
  readonly href: string;
}

export interface CheckoutFilterViewModel {
  readonly projectId: string;
  readonly selectedCheckout: string | null;
  readonly allHref: string;
  readonly options: readonly CheckoutFilterOption[];
}

export interface CrossProjectCheckoutBanner {
  readonly title: '路径历史（跨项目）';
  readonly checkout: string;
  readonly displayPath: string;
  readonly clearHref: string;
}

export interface PollingPillViewModel {
  readonly status: PollingStatus;
  readonly statusLabel: string;
  readonly activeIntervalMs: number | null;
  readonly intervalLabel: string;
  readonly lastUpdatedAt: number | null;
  readonly lastUpdatedLabel: string;
  readonly paused: boolean;
  readonly hidden: boolean;
}

export interface ShellHeaderViewModel {
  readonly homeHref: string;
  readonly allProjectsHref: string;
  readonly allProjectsSelected: boolean;
  readonly selectedProject: ProjectIdentity | null;
  readonly selectedProjectLabel: string;
  readonly projectSearch: string;
  readonly projectGroups: readonly ProjectComboboxGroup[];
  readonly totalProjectCount: number;
  readonly matchedProjectCount: number;
  readonly projectsLoading: boolean;
  readonly projectsError: string | null;
  readonly checkoutFilter: CheckoutFilterViewModel | null;
  readonly crossProjectCheckout: CrossProjectCheckoutBanner | null;
  readonly polling: PollingPillViewModel;
}

export interface ShellCallbacks {
  readonly onProjectSearchChange: (search: string) => void;
  readonly onSelectProject: (project: ProjectIdentity | null) => void;
  readonly onSelectCheckout: (checkout: string | null) => void;
  readonly onClearCheckoutHistory: () => void;
  readonly onRefresh: () => void;
  readonly onTogglePaused: () => void;
}

export interface ShellProps {
  readonly header: ShellHeaderViewModel;
  readonly callbacks: ShellCallbacks;
  readonly leadingSlot?: ReactNode;
  readonly onNavigate?: ((href: string) => void) | undefined;
  readonly children?: ReactNode;
}
