import { Cpu, FileText } from 'lucide-react';
import { EXPLICIT_UNKNOWN } from '../../domain';
import {
  cn,
  CollapsibleCard,
  ContextUsageBar,
  CopyButton,
  EmptyDiagnosticPanel,
  MarkdownView,
} from '../../ui';
import type {
  AttemptInspectorCallbacks,
  ModelTabViewModel,
  PromptCardViewModel,
} from './contracts';

export interface ModelTabViewProps {
  readonly viewModel: ModelTabViewModel | null;
  readonly callbacks: AttemptInspectorCallbacks['model'];
}

function PromptCard({
  prompt,
  onToggleCollapsed,
  onChangeViewMode,
}: {
  readonly prompt: PromptCardViewModel;
  readonly onToggleCollapsed: () => void;
  readonly onChangeViewMode: (mode: 'text' | 'markdown') => void;
}) {
  return (
    <CollapsibleCard
      title={prompt.title}
      subtitle={
        <span className="font-mono tabular-nums">
          {prompt.charCount} 字符 · {prompt.lineCount} 行
        </span>
      }
      open={!prompt.collapsed}
      onOpenChange={onToggleCollapsed}
      actions={
        <div className="flex items-center gap-1.5">
          <div
            role="group"
            aria-label={`${prompt.title} 显示模式`}
            className="inline-flex overflow-hidden rounded-sm border border-border-default bg-surface"
          >
            <button
              type="button"
              aria-pressed={prompt.viewMode === 'text'}
              onClick={(event) => {
                event.preventDefault();
                onChangeViewMode('text');
              }}
              className={cn(
                'px-2 py-0.5 text-meta font-medium transition-colors cursor-pointer',
                prompt.viewMode === 'text'
                  ? 'bg-accent-soft text-accent'
                  : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
              )}
            >
              纯文本
            </button>
            <button
              type="button"
              aria-pressed={prompt.viewMode === 'markdown'}
              onClick={(event) => {
                event.preventDefault();
                onChangeViewMode('markdown');
              }}
              className={cn(
                'border-l border-border-default px-2 py-0.5 text-meta font-medium transition-colors cursor-pointer',
                prompt.viewMode === 'markdown'
                  ? 'bg-accent-soft text-accent'
                  : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
              )}
            >
              Markdown
            </button>
          </div>
          <CopyButton
            text={prompt.content}
            label="复制"
            ariaLabel={`复制 ${prompt.title}`}
            size="xs"
            disabled={prompt.content.length === 0}
          />
        </div>
      }
    >
      {prompt.content.trim().length === 0 ? (
        <p className="text-table text-ink-muted">暂无内容</p>
      ) : prompt.viewMode === 'markdown' ? (
        <MarkdownView content={prompt.content} />
      ) : (
        <pre className="max-h-[30rem] overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border-subtle bg-surface-inset p-3 font-mono text-table leading-relaxed text-ink-primary">
          {prompt.content}
        </pre>
      )}
    </CollapsibleCard>
  );
}

/**
 * Tab 3「模型与提示词」纯展示视图：
 * - 上半区并排展示 actual vs settings 差异高亮对照表及五行 Token 明细与上下文占比条
 * - 下半区展示默认折叠的「实际输入（input）」与「角色指令（instructions）」卡片
 */
export function ModelTabView({ viewModel, callbacks }: ModelTabViewProps) {
  if (viewModel === null) {
    return (
      <EmptyDiagnosticPanel
        kind="empty"
        title="无模型调用记录"
        description="当前阶段为非角色阶段，或尚未记录模型执行参数与提示词。"
        compact
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-sm border border-border-subtle bg-surface-subtle px-3 py-2 font-mono text-meta text-ink-secondary">
        <span className="inline-flex items-center gap-1.5 font-sans font-semibold text-ink-primary">
          <Cpu aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
          <span>运行时元数据</span>
        </span>
        <span>
          executable:{' '}
          <strong className="font-medium text-ink-primary">
            {viewModel.runtimeMeta.executable ?? EXPLICIT_UNKNOWN}
          </strong>
        </span>
        <span>
          version:{' '}
          <strong className="font-medium text-ink-primary">
            {viewModel.runtimeMeta.version ?? EXPLICIT_UNKNOWN}
          </strong>
        </span>
        {viewModel.runtimeMeta.threadId !== null ? (
          <span className="inline-flex items-center gap-1">
            <span>threadId:</span>
            <strong className="font-medium text-ink-primary">
              {viewModel.runtimeMeta.threadId}
            </strong>
            <CopyButton
              text={viewModel.runtimeMeta.threadId}
              ariaLabel="复制 threadId"
              size="xs"
              iconOnly
            />
          </span>
        ) : null}
        {viewModel.simulated || viewModel.runtimeMeta.simulated ? (
          <span className="rounded-pill border border-warning-border bg-warning-bg px-2 py-0 font-sans text-micro font-medium text-warning-text">
            模拟数据
          </span>
        ) : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        <section className="overflow-hidden rounded-md border border-border-subtle bg-surface lg:col-span-7">
          <div className="border-b border-border-subtle bg-surface-subtle px-3 py-2 text-table font-semibold text-ink-primary">
            实际执行参数（actual）与声明配置（settings）对照
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-table">
              <thead className="border-b border-border-default bg-surface-subtle text-meta text-ink-secondary">
                <tr>
                  <th className="px-3 py-1.5 font-semibold">参数</th>
                  <th className="px-3 py-1.5 font-semibold">实际 (actual)</th>
                  <th className="px-3 py-1.5 font-semibold">配置 (settings)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {viewModel.comparisonRows.map((row) => (
                  <tr
                    key={row.key}
                    data-differs={row.differs ? 'true' : 'false'}
                    className={cn(
                      row.differs
                        ? 'bg-warning-bg/60'
                        : 'hover:bg-surface-subtle/60',
                    )}
                  >
                    <td className="px-3 py-1.5 text-meta font-medium text-ink-secondary whitespace-nowrap">
                      <span>{row.label}</span>
                      {row.differs ? (
                        <span className="ml-1.5 rounded-pill border border-warning-border bg-warning-bg px-1.5 py-0 text-micro font-medium text-warning-text">
                          差异
                        </span>
                      ) : null}
                    </td>
                    <td
                      className={cn(
                        'px-3 py-1.5 font-mono text-meta break-all',
                        row.differs
                          ? 'font-semibold text-warning-text'
                          : 'text-ink-primary',
                      )}
                    >
                      {row.actualDisplay}
                    </td>
                    <td className="px-3 py-1.5 font-mono text-meta text-ink-secondary break-all">
                      {row.settingsDisplay}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="flex flex-col justify-between overflow-hidden rounded-md border border-border-subtle bg-surface lg:col-span-5">
          <div>
            <div className="flex items-center justify-between border-b border-border-subtle bg-surface-subtle px-3 py-2">
              <span className="text-table font-semibold text-ink-primary">
                Token 用量明细
              </span>
              {viewModel.cacheHitPct !== null ? (
                <span className="font-mono text-meta text-accent tabular-nums">
                  缓存命中 {viewModel.cacheHitPct}%
                </span>
              ) : null}
            </div>
            <table className="w-full border-collapse text-left text-table">
              <tbody className="divide-y divide-border-subtle">
                {viewModel.tokenRows.map((row) => (
                  <tr
                    key={row.key}
                    className={cn(
                      row.key === 'total' && 'bg-surface-subtle font-semibold',
                    )}
                  >
                    <td className="px-3 py-1.5 font-mono text-meta text-ink-secondary">
                      {row.label}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono text-table text-ink-primary tabular-nums">
                      {row.formatted}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-2 border-t border-border-subtle bg-surface-subtle/60 p-3">
            <div className="flex items-center justify-between text-meta text-ink-secondary">
              <span className="font-medium">上下文窗口占用</span>
              <span className="font-mono tabular-nums text-ink-primary">
                {viewModel.lastTokensLabel} / {viewModel.contextWindowLabel}
              </span>
            </div>
            <ContextUsageBar
              stats={viewModel.contextWindow}
              className="w-full"
            />
          </div>
        </section>
      </div>

      <section className="space-y-3" aria-label="提示词与输入">
        <div className="flex items-center gap-1.5 text-table font-semibold text-ink-primary">
          <FileText aria-hidden="true" className="h-4 w-4 text-ink-muted" />
          <span>提示词与输入</span>
        </div>
        <div className="space-y-3">
          {viewModel.prompts.map((prompt) => (
            <PromptCard
              key={prompt.id}
              prompt={prompt}
              onToggleCollapsed={() =>
                callbacks.onTogglePromptCollapsed(prompt.id)
              }
              onChangeViewMode={(mode) =>
                callbacks.onChangePromptViewMode(prompt.id, mode)
              }
            />
          ))}
        </div>
      </section>
    </div>
  );
}
