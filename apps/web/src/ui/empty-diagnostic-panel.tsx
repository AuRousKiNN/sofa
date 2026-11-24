import type { MouseEvent } from 'react';
import {
  AlertTriangle,
  Database,
  FileSearch,
  FilterX,
  Inbox,
  XCircle,
} from 'lucide-react';
import type { SemanticTone } from '../domain';
import { cn } from './cn';

export type DiagnosticKind =
  | 'history-unavailable'
  | 'invalid-query'
  | 'not-found'
  | 'error'
  | 'empty-db'
  | 'empty-scope'
  | 'empty-page'
  | 'empty-filter'
  | 'empty';

export type DiagnosticAction =
  | {
      readonly kind: 'button';
      readonly label: string;
      readonly onClick: () => void;
      readonly variant?: 'primary' | 'secondary';
    }
  | {
      readonly kind: 'link';
      readonly label: string;
      readonly href: string;
      readonly onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
      readonly variant?: 'primary' | 'secondary';
    };

export interface EmptyDiagnosticPanelProps {
  readonly kind: DiagnosticKind;
  readonly title?: string;
  readonly description?: string;
  readonly code?: string;
  readonly details?: readonly string[];
  readonly actions?: readonly DiagnosticAction[];
  readonly compact?: boolean;
  readonly className?: string;
}

interface DiagnosticDefaults {
  readonly tone: SemanticTone;
  readonly title: string;
  readonly description: string;
}

function getDiagnosticDefaults(kind: DiagnosticKind): DiagnosticDefaults {
  switch (kind) {
    case 'history-unavailable':
      return {
        tone: 'warning',
        title: '运行数据库尚未就绪',
        description:
          '当前工作目录尚未生成历史数据库，页面将持续低频重试并在就绪后自动恢复。',
      };
    case 'invalid-query':
      return {
        tone: 'danger',
        title: '查询参数无效',
        description: '当前 URL 查询参数不符合只读接口约束，请重置后继续浏览。',
      };
    case 'not-found':
      return {
        tone: 'warning',
        title: '未找到目标记录',
        description: '请求的运行或阶段尝试不存在，可能已被清理或链接已失效。',
      };
    case 'error':
      return {
        tone: 'danger',
        title: '数据加载失败',
        description: '读取观测数据时发生异常，可尝试重新加载或返回首页。',
      };
    case 'empty-db':
      return {
        tone: 'neutral',
        title: '尚无运行记录',
        description:
          '执行一次 SOFA 工作流后，运行轨迹与阶段证据将自动出现在此处。',
      };
    case 'empty-scope':
      return {
        tone: 'neutral',
        title: '当前范围下暂无运行',
        description: '所选项目或工作区下没有匹配的运行记录。',
      };
    case 'empty-page':
      return {
        tone: 'neutral',
        title: '当前页超出数据范围',
        description: '请求的页码已超过总页数，可返回第一页查看最新记录。',
      };
    case 'empty-filter':
      return {
        tone: 'neutral',
        title: '当前页筛选无匹配结果',
        description: '当前页已加载的记录均不满足快捷筛选条件。',
      };
    case 'empty':
      return {
        tone: 'neutral',
        title: '暂无数据',
        description: '当前视图没有可展示的内容。',
      };
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function renderDiagnosticIcon(kind: DiagnosticKind, className: string) {
  switch (kind) {
    case 'history-unavailable':
      return <Database aria-hidden="true" className={className} />;
    case 'invalid-query':
    case 'error':
      return <XCircle aria-hidden="true" className={className} />;
    case 'not-found':
      return <FileSearch aria-hidden="true" className={className} />;
    case 'empty-filter':
      return <FilterX aria-hidden="true" className={className} />;
    case 'empty-db':
    case 'empty-scope':
    case 'empty-page':
    case 'empty':
      return <Inbox aria-hidden="true" className={className} />;
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function getPanelToneClasses(tone: SemanticTone): string {
  switch (tone) {
    case 'danger':
      return 'border-danger-border border-l-[3px] border-l-danger-solid bg-danger-bg/50';
    case 'warning':
      return 'border-warning-border bg-warning-bg/60';
    case 'info':
      return 'border-info-border bg-info-bg/50';
    case 'success':
      return 'border-success-border bg-success-bg/50';
    case 'neutral':
      return 'border-border-subtle bg-surface';
    default: {
      const _exhaustive: never = tone;
      return _exhaustive;
    }
  }
}

function getIconToneClasses(tone: SemanticTone): string {
  switch (tone) {
    case 'danger':
      return 'bg-danger-bg text-danger-text border-danger-border';
    case 'warning':
      return 'bg-warning-bg text-warning-text border-warning-border';
    case 'info':
      return 'bg-info-bg text-info-text border-info-border';
    case 'success':
      return 'bg-success-bg text-success-text border-success-border';
    case 'neutral':
      return 'bg-surface-inset text-ink-secondary border-border-default';
    default: {
      const _exhaustive: never = tone;
      return _exhaustive;
    }
  }
}

function getActionClasses(
  variant: 'primary' | 'secondary' = 'secondary',
): string {
  if (variant === 'primary') {
    return 'border-accent bg-accent text-surface hover:bg-accent-hover';
  }
  return 'border-border-default bg-surface text-ink-primary hover:bg-surface-hover';
}

/**
 * 分级空态与诊断面板：
 * - 统一覆盖 503 缺库、400 非法参数、404 缺失、无运行、筛选无匹配与通用错误
 * - 支持语义按钮与链接快捷操作
 */
export function EmptyDiagnosticPanel({
  kind,
  title,
  description,
  code,
  details,
  actions,
  compact = false,
  className,
}: EmptyDiagnosticPanelProps) {
  const defaults = getDiagnosticDefaults(kind);
  const resolvedTitle = title ?? defaults.title;
  const resolvedDescription = description ?? defaults.description;
  const isErrorLike = defaults.tone === 'danger';

  return (
    <section
      role={isErrorLike ? 'alert' : 'status'}
      data-diagnostic-kind={kind}
      className={cn(
        'rounded-md border text-left',
        compact ? 'p-4' : 'p-6',
        getPanelToneClasses(defaults.tone),
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <div
          className={cn(
            'flex shrink-0 items-center justify-center rounded-sm border',
            compact ? 'h-8 w-8' : 'h-9 w-9',
            getIconToneClasses(defaults.tone),
          )}
        >
          {defaults.tone === 'warning' && kind === 'not-found' ? (
            <AlertTriangle aria-hidden="true" className="h-4 w-4" />
          ) : (
            renderDiagnosticIcon(kind, 'h-4 w-4')
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-section-title font-semibold text-ink-primary">
              {resolvedTitle}
            </h3>
            {code !== undefined && code.length > 0 ? (
              <span className="rounded-xs border border-border-default bg-surface px-1.5 py-0.5 font-mono text-meta text-ink-secondary tabular-nums">
                {code}
              </span>
            ) : null}
          </div>

          {resolvedDescription.length > 0 ? (
            <p className="text-body text-ink-secondary">
              {resolvedDescription}
            </p>
          ) : null}

          {details !== undefined && details.length > 0 ? (
            <ul className="mt-2 list-disc space-y-1 pl-5 text-table text-ink-secondary">
              {details.map((item, idx) => (
                <li key={`${idx}-${item}`} className="break-words">
                  {item}
                </li>
              ))}
            </ul>
          ) : null}

          {actions !== undefined && actions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 pt-2">
              {actions.map((action, idx) => {
                const actionClass = cn(
                  'inline-flex items-center rounded-sm border px-3 py-1.5 text-table font-medium transition-colors cursor-pointer',
                  getActionClasses(action.variant),
                );
                if (action.kind === 'link') {
                  return (
                    <a
                      key={`${idx}-${action.label}`}
                      href={action.href}
                      onClick={action.onClick}
                      className={actionClass}
                    >
                      {action.label}
                    </a>
                  );
                }
                return (
                  <button
                    key={`${idx}-${action.label}`}
                    type="button"
                    onClick={action.onClick}
                    className={actionClass}
                  >
                    {action.label}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
