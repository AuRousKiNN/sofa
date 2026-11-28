import type { MouseEvent } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  PanelLeftClose,
  Pin,
  Search,
  X,
} from 'lucide-react';
import { cn, getToneDotClass, isPlainLeftClick } from '../../ui';
import type { RunSidebarViewModel } from './contracts';

export interface RunSidebarProps {
  readonly sidebar: RunSidebarViewModel;
  readonly onSearchChange: (q: string) => void;
  readonly onPageChange: (page: number) => void;
  readonly onToggleDesktop: () => void;
  readonly onCloseMobile: () => void;
  readonly onNavigate?: ((href: string) => void) | undefined;
}

/**
 * 运行详情页左侧可折叠运行目录窄栏（对齐 Issue #34 方案 B `.vb-rail`）：
 * - 固定 264px 窄栏，白底 + 默认灰阶边框
 * - 极简 3 行条目骨架：圆点 + workflow + project + elapsed / 粗体标题 / 紧凑等宽进度与验收态
 * - 选中项高亮浅青底色 + 深青 1px 实线边框
 */
export function RunSidebar({
  sidebar,
  onSearchChange,
  onPageChange,
  onToggleDesktop,
  onCloseMobile,
  onNavigate,
}: RunSidebarProps) {
  function handleNavigate(
    event: MouseEvent<HTMLAnchorElement>,
    href: string,
    closeDrawer: boolean,
  ): void {
    if (onNavigate === undefined || !isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(href);
    if (closeDrawer) {
      onCloseMobile();
    }
  }

  function renderSidebarContent(isMobileDrawer: boolean) {
    return (
      <div className="flex h-full flex-col bg-surface">
        <div className="flex h-12 items-center justify-between gap-2 border-b border-border-muted px-3.5">
          <a
            href={sidebar.backToIndexHref}
            onClick={(event) => {
              handleNavigate(event, sidebar.backToIndexHref, isMobileDrawer);
            }}
            className="inline-flex items-center gap-1.5 rounded-sm px-1.5 py-1 text-table font-semibold text-ink-secondary transition-colors hover:bg-surface-muted hover:text-ink-primary"
          >
            <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
            <span>返回首页</span>
          </a>
          <div className="flex items-center gap-1">
            {!isMobileDrawer ? (
              <button
                type="button"
                aria-label="收起运行目录"
                title="收起运行目录"
                onClick={onToggleDesktop}
                className="inline-flex h-7 w-7 items-center justify-center rounded-sm border border-border-default bg-surface-muted text-ink-secondary transition-colors hover:bg-surface-hover-strong hover:text-ink-primary cursor-pointer"
              >
                <PanelLeftClose aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                aria-label="关闭运行目录"
                onClick={onCloseMobile}
                className="inline-flex h-7 w-7 items-center justify-center rounded-sm border border-border-default bg-surface-muted text-ink-secondary transition-colors hover:bg-surface-hover-strong hover:text-ink-primary cursor-pointer"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="border-b border-border-subtle px-3 py-2.5">
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
            />
            <input
              type="search"
              value={sidebar.q}
              aria-label="筛选运行目录"
              placeholder="筛选运行、项目或 ID…"
              onChange={(event) => {
                onSearchChange(event.target.value);
              }}
              className="h-8 w-full rounded-sm border border-border-default bg-surface-muted pr-2.5 pl-8 text-table text-ink-primary placeholder:text-ink-muted focus:border-accent focus:bg-surface focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-1 flex-col gap-1.5 overflow-y-auto p-2">
          {sidebar.invalidQueryIssues.length > 0 ? (
            <div
              role="alert"
              className="rounded-sm border border-danger-alert-border bg-danger-pill-bg px-2.5 py-2 text-meta text-danger-text"
            >
              目录查询参数无效，已暂停加载列表。
            </div>
          ) : null}

          {sidebar.error !== null ? (
            <div
              role="alert"
              className="rounded-sm border border-danger-alert-border bg-danger-pill-bg px-2.5 py-2 text-meta text-danger-text"
            >
              {sidebar.error}
            </div>
          ) : null}

          {sidebar.loading && sidebar.items.length === 0 ? (
            <div className="space-y-2 p-1">
              <div className="h-16 animate-pulse rounded-md bg-surface-inset" />
              <div className="h-16 animate-pulse rounded-md bg-surface-inset" />
              <div className="h-16 animate-pulse rounded-md bg-surface-inset" />
            </div>
          ) : null}

          {!sidebar.loading &&
          sidebar.error === null &&
          sidebar.items.length === 0 ? (
            <p className="px-2 py-4 text-center text-meta text-ink-muted">
              当前目录无匹配运行
            </p>
          ) : null}

          {sidebar.items.map((item) => {
            const isRunning = item.status === 'running';
            return (
              <a
                key={`${item.pinned ? 'pinned-' : ''}${item.runId}`}
                href={item.href}
                aria-current={item.active ? 'page' : undefined}
                data-pinned={item.pinned ? 'true' : undefined}
                onClick={(event) => {
                  handleNavigate(event, item.href, isMobileDrawer);
                }}
                className={cn(
                  'block w-full rounded-md border p-2.5 text-left transition-colors',
                  item.active
                    ? 'border-accent bg-accent-soft'
                    : 'border-transparent bg-transparent hover:border-border-muted hover:bg-surface-muted',
                )}
              >
                {item.pinned && item.pinnedLabel !== null ? (
                  <div className="mb-1 flex items-center gap-1 text-micro font-semibold text-accent">
                    <Pin aria-hidden="true" className="h-3 w-3" />
                    <span>{item.pinnedLabel}</span>
                  </div>
                ) : null}

                {/* Row 1: status dot + workflow + project + elapsed */}
                <div className="flex items-center gap-1.5 text-meta text-ink-secondary">
                  <span
                    aria-label={item.statusPresentation.label}
                    title={item.statusPresentation.label}
                    data-pulse={isRunning ? 'true' : undefined}
                    className={cn(
                      'inline-block h-[7px] w-[7px] shrink-0 rounded-pill',
                      getToneDotClass(item.statusPresentation.tone),
                      isRunning && 'animate-pulse',
                    )}
                  />
                  <span className="shrink-0 font-mono font-bold text-ink-primary">
                    {item.workflow}
                  </span>
                  <span
                    title={item.projectLabel}
                    className="min-w-0 truncate whitespace-pre text-ink-secondary"
                  >
                    {item.projectLabel}
                  </span>
                  <span className="ml-auto shrink-0 font-mono tabular-nums text-ink-secondary">
                    {item.elapsedLabel}
                  </span>
                </div>

                {/* Row 2: title + optional shortId */}
                <div className="mt-[5px] mb-[4px] flex items-baseline gap-1.5">
                  <span className="min-w-0 flex-1 truncate text-table font-semibold leading-[1.35] text-ink-primary">
                    {item.title}
                  </span>
                  {item.showShortId ? (
                    <span className="shrink-0 font-mono text-micro text-ink-muted tabular-nums">
                      {item.shortId}
                    </span>
                  ) : null}
                </div>

                {/* Row 3: stage progress · acceptance */}
                <div className="flex items-center gap-[5px] font-mono text-[11px] text-ink-muted tabular-nums">
                  <span>{item.stageProgressText}</span>
                  <span aria-hidden="true">·</span>
                  <span>{item.acceptancePresentation.label}</span>
                </div>
              </a>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border-subtle bg-surface-subtle px-3 py-2 text-meta text-ink-secondary">
          <span className="font-mono tabular-nums">
            {sidebar.pagination.page} /{' '}
            {Math.max(1, sidebar.pagination.totalPages)}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="目录上一页"
              disabled={!sidebar.pagination.canPrevPage}
              onClick={() => {
                onPageChange(sidebar.pagination.page - 1);
              }}
              className={cn(
                'inline-flex h-6 w-6 items-center justify-center rounded-sm border transition-colors',
                sidebar.pagination.canPrevPage
                  ? 'border-border-default bg-surface text-ink-primary hover:bg-surface-hover-strong cursor-pointer'
                  : 'border-border-subtle bg-surface-muted text-ink-muted cursor-not-allowed',
              )}
            >
              <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="目录下一页"
              disabled={!sidebar.pagination.canNextPage}
              onClick={() => {
                onPageChange(sidebar.pagination.page + 1);
              }}
              className={cn(
                'inline-flex h-6 w-6 items-center justify-center rounded-sm border transition-colors',
                sidebar.pagination.canNextPage
                  ? 'border-border-default bg-surface text-ink-primary hover:bg-surface-hover-strong cursor-pointer'
                  : 'border-border-subtle bg-surface-muted text-ink-muted cursor-not-allowed',
              )}
            >
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Desktop (>= 1024px) collapsible 264px rail */}
      {sidebar.desktopOpen ? (
        <aside
          aria-label="运行目录"
          className="hidden w-[264px] shrink-0 border-r border-border-default bg-surface lg:block"
        >
          <div className="sticky top-12 h-[calc(100vh-3rem)]">
            {renderSidebarContent(false)}
          </div>
        </aside>
      ) : null}

      {/* Mobile (< 1024px) slide-over drawer */}
      {sidebar.mobileOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="运行目录抽屉"
          className="fixed inset-0 z-50 flex lg:hidden"
        >
          <div
            aria-hidden="true"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-ink-primary/25"
          />
          <div className="relative z-10 h-full w-80 max-w-[85vw] border-r border-border-default bg-surface shadow-[var(--shadow-popover)]">
            {renderSidebarContent(true)}
          </div>
        </div>
      ) : null}
    </>
  );
}
