import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from './cn';

export interface MarkdownViewProps {
  readonly content: string;
  readonly emptyText?: string;
  readonly className?: string;
}

const REMARK_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mt-4 mb-2 border-b border-border-subtle pb-1.5 text-page-title font-semibold text-ink-primary first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-4 mb-2 text-section-title font-semibold text-ink-primary first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-3 mb-1.5 text-body font-semibold text-ink-primary first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mt-3 mb-1 text-table font-semibold text-ink-secondary first:mt-0">
      {children}
    </h4>
  ),
  p: ({ children }) => (
    <p className="my-2 text-body leading-relaxed text-ink-primary first:mt-0 last:mb-0">
      {children}
    </p>
  ),
  ul: ({ children }) => (
    <ul className="my-2 list-disc space-y-1 pl-5 text-body text-ink-primary">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 list-decimal space-y-1 pl-5 text-body text-ink-primary">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="leading-relaxed">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 border-l-[3px] border-l-accent bg-accent-soft/60 py-1.5 pr-3 pl-3 text-ink-secondary">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-3 border-border-subtle" />,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-accent underline decoration-accent-border underline-offset-2 transition-colors hover:text-accent-hover"
    >
      {children}
    </a>
  ),
  pre: ({ children }) => (
    <pre className="my-2.5 overflow-x-auto rounded-sm border border-border-subtle bg-surface-inset p-3 font-mono text-table leading-relaxed text-ink-primary">
      {children}
    </pre>
  ),
  code: ({ className, children }) => {
    const isBlock =
      typeof className === 'string' && className.includes('language-');
    if (isBlock) {
      return (
        <code
          className={cn('font-mono text-table text-ink-primary', className)}
        >
          {children}
        </code>
      );
    }
    return (
      <code className="rounded-xs border border-border-subtle bg-surface-inset px-1 py-0.5 font-mono text-table text-ink-primary">
        {children}
      </code>
    );
  },
  table: ({ children }) => (
    <div className="my-2.5 overflow-x-auto rounded-sm border border-border-subtle">
      <table className="w-full border-collapse text-left text-table">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="border-b border-border-default bg-surface-subtle text-ink-secondary">
      {children}
    </thead>
  ),
  tbody: ({ children }) => (
    <tbody className="divide-y divide-border-subtle bg-surface">
      {children}
    </tbody>
  ),
  tr: ({ children }) => (
    <tr className="transition-colors hover:bg-surface-subtle">{children}</tr>
  ),
  th: ({ children }) => (
    <th className="px-3 py-1.5 font-semibold whitespace-nowrap">{children}</th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-1.5 align-top text-ink-primary">{children}</td>
  ),
};

/**
 * 安全 Markdown 视图：
 * - 基于 react-markdown + remark-gfm，默认禁用原始 HTML 直通防 XSS
 * - 支持 GFM 表格、内嵌/块级代码与深青左侧引用边条
 */
export function MarkdownView({
  content,
  emptyText = '暂无内容',
  className,
}: MarkdownViewProps) {
  if (content.trim().length === 0) {
    return (
      <p className={cn('text-table text-ink-muted', className)}>{emptyText}</p>
    );
  }

  return (
    <div
      className={cn(
        'min-w-0 break-words text-body text-ink-primary',
        className,
      )}
    >
      <Markdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {content}
      </Markdown>
    </div>
  );
}
