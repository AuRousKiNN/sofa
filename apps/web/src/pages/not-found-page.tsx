import type { MouseEvent } from 'react';
import { useRouter } from '../router';
import { EmptyDiagnosticPanel, isPlainLeftClick } from '../ui';

export interface NotFoundPageProps {
  readonly pathname: string;
}

/** 未匹配路由 404 兜底页面。 */
export function NotFoundPage({ pathname }: NotFoundPageProps) {
  const { hrefFor, push } = useRouter();
  const homeHref = hrefFor({ kind: 'runs' });

  function handleBackHome(event: MouseEvent<HTMLAnchorElement>): void {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    push(homeHref);
  }

  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-6">
      <EmptyDiagnosticPanel
        kind="not-found"
        code="404"
        title="页面不存在"
        description={`未找到匹配的观测页面路径：${pathname}`}
        actions={[
          {
            kind: 'link',
            label: '返回运行列表',
            href: homeHref,
            onClick: handleBackHome,
            variant: 'primary',
          },
        ]}
      />
    </div>
  );
}
