import { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
} from 'lucide-react';
import {
  extractTopLevelJsonEntries,
  formatJsonText,
  tokenizeJsonLines,
  type JsonLine,
  type JsonTokenKind,
  type JsonTopLevelEntry,
} from '../domain';
import { cn } from './cn';
import { CopyButton } from './copy-button';

export interface JsonViewerProps {
  readonly formatted?: string;
  readonly lines?: readonly JsonLine[];
  readonly topLevelEntries?: readonly JsonTopLevelEntry[];
  readonly value?: unknown;
  readonly collapsedKeys?: ReadonlySet<string>;
  readonly defaultCollapsedKeys?: readonly string[];
  readonly onToggleCollapseKey?: (key: string) => void;
  readonly onExpandAll?: () => void;
  readonly onCollapseAll?: () => void;
  readonly showLineNumbers?: boolean;
  readonly showJumpBar?: boolean;
  readonly copyLabel?: string;
  readonly maxHeightClassName?: string;
  readonly className?: string;
}

function getTokenClassName(kind: JsonTokenKind): string | undefined {
  switch (kind) {
    case 'key':
      return 'text-accent font-medium';
    case 'string':
      return 'text-success-text';
    case 'number':
      return 'text-info-text';
    case 'boolean':
    case 'null':
      return 'text-warning-text font-medium';
    case 'punctuation':
      return 'text-ink-muted';
    case 'whitespace':
      return undefined;
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function getCollapsedSummary(entry: JsonTopLevelEntry): string {
  const hiddenLines = Math.max(0, entry.endLine - entry.startLine);
  if (entry.valueKind === 'array') {
    return `[ … ${hiddenLines} 行 ]`;
  }
  return `{ … ${hiddenLines} 行 }`;
}

/**
 * 只读 JSON 语法高亮查看器：
 * - 消费 L1 词法分词结果直接渲染为 React 元素，绝不使用原生 HTML 注入
 * - 复用语义色阶（Key 深青、String 森林绿、Number 信息蓝、Boolean/Null 琥珀棕、标点弱化灰）
 * - 支持顶层字段折叠/展开、快速跳转与一键复制（兼容受控与非受控模式）
 */
export function JsonViewer({
  formatted,
  lines,
  topLevelEntries,
  value,
  collapsedKeys,
  defaultCollapsedKeys,
  onToggleCollapseKey,
  onExpandAll,
  onCollapseAll,
  showLineNumbers = true,
  showJumpBar = true,
  copyLabel = '复制 JSON',
  maxHeightClassName = 'max-h-[36rem]',
  className,
}: JsonViewerProps) {
  const [uncontrolledCollapsed, setUncontrolledCollapsed] = useState<
    ReadonlySet<string>
  >(() => new Set(defaultCollapsedKeys ?? []));
  const [highlightedLine, setHighlightedLine] = useState<number | null>(null);
  const lineRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const resolvedFormatted = useMemo(() => {
    if (formatted !== undefined) return formatted;
    return formatJsonText(value);
  }, [formatted, value]);

  const resolvedLines = useMemo(() => {
    if (lines !== undefined) return lines;
    return tokenizeJsonLines(resolvedFormatted);
  }, [lines, resolvedFormatted]);

  const resolvedEntries = useMemo(() => {
    if (topLevelEntries !== undefined) return topLevelEntries;
    return extractTopLevelJsonEntries(resolvedFormatted);
  }, [topLevelEntries, resolvedFormatted]);

  const activeCollapsed = collapsedKeys ?? uncontrolledCollapsed;
  const isControlled = collapsedKeys !== undefined;

  const collapsibleEntries = useMemo(
    () => resolvedEntries.filter((entry) => entry.collapsible),
    [resolvedEntries],
  );

  const entryByStartLine = useMemo(() => {
    const map = new Map<number, JsonTopLevelEntry>();
    for (const entry of resolvedEntries) {
      map.set(entry.startLine, entry);
    }
    return map;
  }, [resolvedEntries]);

  const hiddenLineSet = useMemo(() => {
    const hidden = new Set<number>();
    for (const entry of resolvedEntries) {
      if (!entry.collapsible || !activeCollapsed.has(entry.key)) continue;
      for (
        let lineNo = entry.startLine + 1;
        lineNo <= entry.endLine;
        lineNo += 1
      ) {
        hidden.add(lineNo);
      }
    }
    return hidden;
  }, [resolvedEntries, activeCollapsed]);

  const handleToggleKey = (key: string): void => {
    if (onToggleCollapseKey) {
      onToggleCollapseKey(key);
    }
    if (!isControlled) {
      setUncontrolledCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(key)) {
          next.delete(key);
        } else {
          next.add(key);
        }
        return next;
      });
    }
  };

  const handleExpandAll = (): void => {
    if (onExpandAll) {
      onExpandAll();
    }
    if (!isControlled) {
      setUncontrolledCollapsed(new Set());
    }
  };

  const handleCollapseAll = (): void => {
    if (onCollapseAll) {
      onCollapseAll();
    }
    if (!isControlled) {
      setUncontrolledCollapsed(
        new Set(collapsibleEntries.map((entry) => entry.key)),
      );
    }
  };

  const handleJumpToEntry = (entry: JsonTopLevelEntry): void => {
    if (entry.collapsible && activeCollapsed.has(entry.key)) {
      handleToggleKey(entry.key);
    }
    setHighlightedLine(entry.startLine);
    const target = lineRefs.current.get(entry.startLine);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest' });
    }
  };

  const allCollapsibleFolded =
    collapsibleEntries.length > 0 &&
    collapsibleEntries.every((entry) => activeCollapsed.has(entry.key));

  return (
    <div
      className={cn(
        'overflow-hidden rounded-md border border-border-subtle bg-surface',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {showJumpBar && resolvedEntries.length > 0 ? (
            <>
              <span className="text-meta font-medium text-ink-muted">
                顶层字段
              </span>
              {resolvedEntries.map((entry) => {
                const isFolded =
                  entry.collapsible && activeCollapsed.has(entry.key);
                return (
                  <button
                    key={entry.key}
                    type="button"
                    data-json-jump={entry.key}
                    onClick={() => handleJumpToEntry(entry)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-xs border px-1.5 py-0.5 font-mono text-meta transition-colors cursor-pointer',
                      highlightedLine === entry.startLine
                        ? 'border-accent-border bg-accent-soft text-accent'
                        : 'border-border-default bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
                    )}
                  >
                    <span>{entry.key}</span>
                    {isFolded ? (
                      <span className="text-micro text-ink-muted">…</span>
                    ) : null}
                  </button>
                );
              })}
            </>
          ) : (
            <span className="font-mono text-meta text-ink-muted tabular-nums">
              {resolvedLines.length} 行
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {collapsibleEntries.length > 0 ? (
            <>
              <button
                type="button"
                data-json-action="expand-all"
                disabled={activeCollapsed.size === 0}
                onClick={handleExpandAll}
                className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2 py-1 text-table text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                <ChevronsUpDown aria-hidden="true" className="h-3.5 w-3.5" />
                <span>全部展开</span>
              </button>
              <button
                type="button"
                data-json-action="collapse-all"
                disabled={allCollapsibleFolded}
                onClick={handleCollapseAll}
                className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-surface px-2 py-1 text-table text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                <ChevronsDownUp aria-hidden="true" className="h-3.5 w-3.5" />
                <span>全部折叠</span>
              </button>
            </>
          ) : null}
          <CopyButton
            text={resolvedFormatted}
            label={copyLabel}
            ariaLabel={copyLabel}
            size="sm"
          />
        </div>
      </div>

      <div
        className={cn(
          'overflow-auto bg-surface-inset/70 py-2 font-mono text-table leading-relaxed',
          maxHeightClassName,
        )}
      >
        {resolvedLines.map((line) => {
          if (hiddenLineSet.has(line.lineNumber)) {
            return null;
          }
          const entry = entryByStartLine.get(line.lineNumber);
          const isCollapsible = entry !== undefined && entry.collapsible;
          const isFolded = isCollapsible && activeCollapsed.has(entry.key);
          const isHighlighted = highlightedLine === line.lineNumber;

          return (
            <div
              key={line.lineNumber}
              ref={(node) => {
                if (node) {
                  lineRefs.current.set(line.lineNumber, node);
                } else {
                  lineRefs.current.delete(line.lineNumber);
                }
              }}
              data-json-line={line.lineNumber}
              className={cn(
                'flex items-start px-3 hover:bg-surface-hover/70',
                isHighlighted && 'bg-accent-soft',
              )}
            >
              {showLineNumbers ? (
                <span className="mr-3 inline-block w-9 shrink-0 text-right text-meta text-ink-muted tabular-nums select-none">
                  {line.lineNumber}
                </span>
              ) : null}

              <span className="mr-1 inline-flex w-4 shrink-0 items-center justify-center pt-0.5">
                {isCollapsible ? (
                  <button
                    type="button"
                    data-json-toggle={entry.key}
                    aria-expanded={!isFolded}
                    aria-label={
                      isFolded ? `展开 ${entry.key}` : `折叠 ${entry.key}`
                    }
                    onClick={() => handleToggleKey(entry.key)}
                    className="inline-flex h-4 w-4 items-center justify-center rounded-xs text-ink-muted hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
                  >
                    {isFolded ? (
                      <ChevronRight
                        aria-hidden="true"
                        className="h-3.5 w-3.5"
                      />
                    ) : (
                      <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
                    )}
                  </button>
                ) : null}
              </span>

              <span className="min-w-0 flex-1 whitespace-pre">
                {line.tokens.map((token, idx) => {
                  if (token.kind === 'whitespace') {
                    return <span key={idx}>{token.value}</span>;
                  }
                  return (
                    <span
                      key={idx}
                      data-json-token={token.kind}
                      className={getTokenClassName(token.kind)}
                    >
                      {token.value}
                    </span>
                  );
                })}
                {isFolded ? (
                  <button
                    type="button"
                    data-json-collapsed={entry.key}
                    onClick={() => handleToggleKey(entry.key)}
                    className="ml-2 inline-flex items-center rounded-xs border border-border-default bg-surface px-1.5 py-0 text-meta text-ink-secondary hover:border-accent-border hover:text-accent cursor-pointer"
                  >
                    {getCollapsedSummary(entry)}
                  </button>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
