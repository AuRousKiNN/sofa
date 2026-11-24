import { useEffect, useId, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { Check, ChevronDown, FolderGit2, Layers, Search } from 'lucide-react';
import type { ProjectIdentity } from '../../api';
import { cn } from '../../ui';
import type { ProjectComboboxGroup, ProjectComboboxOption } from './contracts';

export interface ProjectSwitcherProps {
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
  readonly onProjectSearchChange: (search: string) => void;
  readonly onSelectProject: (project: ProjectIdentity | null) => void;
}

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/**
 * 顶栏项目切换器 Combobox：
 * - 分组展示“显式项目”与“按路径单列”，附类型微标与运行总数
 * - 即时关键字过滤，原样保留大小写与合法路径字符（含末尾空格）
 */
export function ProjectSwitcher({
  allProjectsHref,
  allProjectsSelected,
  selectedProject,
  selectedProjectLabel,
  projectSearch,
  projectGroups,
  totalProjectCount,
  matchedProjectCount,
  projectsLoading,
  projectsError,
  onProjectSearchChange,
  onSelectProject,
}: ProjectSwitcherProps) {
  const [open, setOpen] = useState(false);
  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    searchInputRef.current?.focus();

    function handleDocumentClick(event: globalThis.MouseEvent): void {
      const target = event.target;
      if (
        containerRef.current !== null &&
        target instanceof Node &&
        !containerRef.current.contains(target)
      ) {
        setOpen(false);
      }
    }

    function handleKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    }

    document.addEventListener('mousedown', handleDocumentClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleDocumentClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  function handleSelectAll(event: MouseEvent<HTMLAnchorElement>): void {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onSelectProject(null);
    setOpen(false);
  }

  function handleSelectOption(
    event: MouseEvent<HTMLAnchorElement>,
    option: ProjectComboboxOption,
  ): void {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onSelectProject({ kind: option.kind, id: option.id });
    setOpen(false);
  }

  const selectedBadge =
    selectedProject === null
      ? null
      : selectedProject.kind === 'explicit'
        ? '项目'
        : '路径';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        aria-label="切换项目范围"
        data-testid="project-switcher-trigger"
        onClick={() => {
          setOpen((prev) => !prev);
        }}
        className={cn(
          'inline-flex h-8 max-w-72 items-center gap-2 rounded-sm border px-2.5 text-table transition-colors cursor-pointer sm:max-w-88',
          open
            ? 'border-accent bg-accent-soft text-ink-primary'
            : 'border-border-default bg-surface text-ink-primary hover:bg-surface-hover',
        )}
      >
        <FolderGit2
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0 text-accent"
        />
        {selectedBadge !== null ? (
          <span className="shrink-0 rounded-xs border border-border-default bg-surface-subtle px-1 py-0 text-micro font-medium text-ink-secondary">
            {selectedBadge}
          </span>
        ) : null}
        <span
          title={selectedProjectLabel}
          className="min-w-0 truncate font-medium whitespace-pre"
        >
          {selectedProjectLabel}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform',
            open && 'rotate-180',
          )}
        />
      </button>

      {open ? (
        <div
          id={listboxId}
          role="listbox"
          aria-label="项目列表"
          className="absolute left-0 z-40 mt-1.5 w-88 max-w-[calc(100vw-2rem)] rounded-md border border-border-default bg-surface p-2 shadow-[var(--shadow-popover)] sm:w-96"
        >
          <div className="relative mb-2">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
            />
            <input
              ref={searchInputRef}
              type="search"
              value={projectSearch}
              aria-label="筛选项目"
              placeholder="筛选项目名称或工作区路径..."
              onChange={(event) => {
                onProjectSearchChange(event.target.value);
              }}
              className="h-8 w-full rounded-sm border border-border-default bg-surface-subtle pr-2.5 pl-8 text-table text-ink-primary placeholder:text-ink-muted focus:border-accent focus:bg-surface focus:outline-none"
            />
          </div>

          <div className="max-h-80 space-y-2 overflow-y-auto pr-0.5">
            <a
              href={allProjectsHref}
              role="option"
              aria-selected={allProjectsSelected}
              onClick={handleSelectAll}
              className={cn(
                'flex items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-table transition-colors',
                allProjectsSelected
                  ? 'bg-accent-soft font-medium text-accent'
                  : 'text-ink-primary hover:bg-surface-hover',
              )}
            >
              <span className="flex items-center gap-2">
                <Layers aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                <span>全部项目</span>
              </span>
              <span className="flex items-center gap-1.5 text-meta text-ink-muted tabular-nums">
                <span>{totalProjectCount}</span>
                {allProjectsSelected ? (
                  <Check
                    aria-hidden="true"
                    className="h-3.5 w-3.5 text-accent"
                  />
                ) : null}
              </span>
            </a>

            {projectsError !== null ? (
              <p
                role="alert"
                className="rounded-sm border border-danger-border bg-danger-bg px-2.5 py-2 text-meta text-danger-text"
              >
                {projectsError}
              </p>
            ) : null}

            {projectsLoading && totalProjectCount === 0 ? (
              <p className="px-2.5 py-3 text-center text-meta text-ink-muted">
                正在加载项目列表...
              </p>
            ) : null}

            {!projectsLoading &&
            projectsError === null &&
            matchedProjectCount === 0 ? (
              <p className="px-2.5 py-3 text-center text-meta text-ink-muted">
                {projectSearch.length > 0
                  ? '没有匹配当前关键字的项目'
                  : '暂无已记录项目'}
              </p>
            ) : null}

            {projectGroups.map((group) => (
              <div key={group.kind} role="group" aria-label={group.label}>
                <div className="flex items-center justify-between px-2 py-1 text-meta font-medium text-ink-muted">
                  <span>{group.label}</span>
                  <span className="tabular-nums">{group.options.length}</span>
                </div>
                <div className="space-y-0.5">
                  {group.options.map((option) => (
                    <a
                      key={option.key}
                      href={option.href}
                      role="option"
                      aria-selected={option.selected}
                      title={option.label}
                      onClick={(event) => {
                        handleSelectOption(event, option);
                      }}
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-table transition-colors',
                        option.selected
                          ? 'bg-accent-soft font-medium text-accent'
                          : 'text-ink-primary hover:bg-surface-hover',
                      )}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span
                          className={cn(
                            'shrink-0 rounded-xs border px-1 py-0 text-micro font-medium',
                            option.kind === 'explicit'
                              ? 'border-accent-border bg-accent-soft text-accent'
                              : 'border-border-default bg-surface-inset text-ink-secondary',
                          )}
                        >
                          {option.typeLabel}
                        </span>
                        <span
                          className={cn(
                            'min-w-0 truncate whitespace-pre',
                            option.kind === 'checkout' && 'font-mono text-meta',
                          )}
                        >
                          {option.label}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-meta text-ink-muted tabular-nums">
                        <span>{option.runCount}</span>
                        {option.selected ? (
                          <Check
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-accent"
                          />
                        ) : null}
                      </span>
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
