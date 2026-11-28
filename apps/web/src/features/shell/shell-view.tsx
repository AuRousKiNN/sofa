import type { MouseEvent } from 'react';
import { FolderTree, History, X } from 'lucide-react';
import { cn, isPlainLeftClick } from '../../ui';
import type { ShellProps } from './contracts';
import { PollingPill } from './polling-pill';
import { ProjectSwitcher } from './project-switcher';

/**
 * 全局极简顶栏壳层：
 * - 左侧品牌标识（语义链接回首页）与分组项目切换器 Combobox
 * - 右侧实时轮询状态胶囊
 * - 按需展示多工作区显式项目的紧凑子筛选条，或跨项目 `?checkout=` 路径历史上下文条
 */
export function ShellView({
  header,
  callbacks,
  leadingSlot,
  onNavigate,
  children,
}: ShellProps) {
  const showContextStrip =
    header.checkoutFilter !== null || header.crossProjectCheckout !== null;

  function handleHomeClick(event: MouseEvent<HTMLAnchorElement>): void {
    if (onNavigate === undefined || !isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(header.homeHref);
  }

  function handleSelectCheckout(
    event: MouseEvent<HTMLAnchorElement>,
    checkout: string | null,
  ): void {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    callbacks.onSelectCheckout(checkout);
  }

  function handleClearCheckoutHistory(
    event: MouseEvent<HTMLAnchorElement>,
  ): void {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    callbacks.onClearCheckoutHistory();
  }

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink-primary">
      <header className="sticky top-0 z-30 border-b border-border-default bg-surface">
        <div className="flex h-12 items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-3">
            {leadingSlot}
            <a
              href={header.homeHref}
              onClick={handleHomeClick}
              className="inline-flex shrink-0 items-center gap-2 rounded-sm px-1 py-0.5 text-[13px] font-bold tracking-[0.06em] text-ink-primary transition-colors hover:text-accent"
            >
              <img
                src="/favicon.png"
                alt=""
                aria-hidden="true"
                className="h-5 w-5 shrink-0 object-contain"
              />
              <span>SOFA</span>
            </a>

            <span
              aria-hidden="true"
              className="h-4 w-px shrink-0 bg-border-default"
            />

            <ProjectSwitcher
              allProjectsHref={header.allProjectsHref}
              allProjectsSelected={header.allProjectsSelected}
              selectedProject={header.selectedProject}
              selectedProjectLabel={header.selectedProjectLabel}
              projectSearch={header.projectSearch}
              projectGroups={header.projectGroups}
              totalProjectCount={header.totalProjectCount}
              matchedProjectCount={header.matchedProjectCount}
              projectsLoading={header.projectsLoading}
              projectsError={header.projectsError}
              onProjectSearchChange={callbacks.onProjectSearchChange}
              onSelectProject={callbacks.onSelectProject}
            />
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <PollingPill
              polling={header.polling}
              onRefresh={callbacks.onRefresh}
              onTogglePaused={callbacks.onTogglePaused}
            />
          </div>
        </div>

        {showContextStrip ? (
          <div className="border-t border-border-muted bg-surface-muted px-4 py-1.5">
            {header.checkoutFilter !== null ? (
              <nav
                aria-label="工作区子筛选"
                className="flex flex-wrap items-center gap-1.5 text-meta"
              >
                <span className="inline-flex items-center gap-1 font-medium text-ink-secondary">
                  <FolderTree aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>工作区</span>
                </span>
                <a
                  href={header.checkoutFilter.allHref}
                  onClick={(event) => {
                    handleSelectCheckout(event, null);
                  }}
                  aria-current={
                    header.checkoutFilter.selectedCheckout === null
                      ? 'true'
                      : undefined
                  }
                  className={cn(
                    'inline-flex items-center rounded-sm border px-2.5 py-0.5 transition-colors',
                    header.checkoutFilter.selectedCheckout === null
                      ? 'border-accent bg-accent font-semibold text-surface'
                      : 'border-border-default bg-surface text-ink-primary hover:bg-surface-hover-strong',
                  )}
                >
                  全部工作区
                </a>
                {header.checkoutFilter.options.map((option) => (
                  <a
                    key={option.checkout}
                    href={option.href}
                    title={option.fullPath}
                    onClick={(event) => {
                      handleSelectCheckout(event, option.checkout);
                    }}
                    aria-current={option.selected ? 'true' : undefined}
                    className={cn(
                      'inline-flex max-w-64 items-center gap-1.5 rounded-sm border px-2.5 py-0.5 transition-colors',
                      option.selected
                        ? 'border-accent bg-accent font-semibold text-surface'
                        : 'border-border-default bg-surface text-ink-primary hover:bg-surface-hover-strong',
                    )}
                  >
                    <span className="truncate font-mono whitespace-pre">
                      {option.label}
                    </span>
                    <span
                      className={cn(
                        'shrink-0 text-micro tabular-nums',
                        option.selected ? 'text-surface/80' : 'text-ink-muted',
                      )}
                    >
                      {option.runCount}
                    </span>
                  </a>
                ))}
              </nav>
            ) : null}

            {header.crossProjectCheckout !== null ? (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 text-meta"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-pill bg-warning-pill-bg px-2 py-0.5 font-semibold text-warning-text">
                    <History aria-hidden="true" className="h-3 w-3" />
                    <span>{header.crossProjectCheckout.title}</span>
                  </span>
                  <span
                    title={header.crossProjectCheckout.checkout}
                    className="truncate font-mono text-ink-secondary whitespace-pre"
                  >
                    {header.crossProjectCheckout.displayPath}
                  </span>
                </div>

                <a
                  href={header.crossProjectCheckout.clearHref}
                  aria-label="清除路径历史筛选"
                  onClick={handleClearCheckoutHistory}
                  className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-border-default bg-surface px-2 py-0.5 font-medium text-ink-primary transition-colors hover:bg-surface-hover-strong"
                >
                  <X aria-hidden="true" className="h-3 w-3" />
                  <span>清除筛选</span>
                </a>
              </div>
            ) : null}
          </div>
        ) : null}
      </header>

      <main className="flex-1">{children}</main>
    </div>
  );
}
