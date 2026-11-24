import type { AnchorHTMLAttributes, MouseEvent } from 'react';
import { buildHref } from './location';
import type { BuildHrefOptions, RouteTarget } from './location';
import { pushHistory, replaceHistory, useRouter } from './store';

export interface LinkProps extends Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  'href'
> {
  to: RouteTarget;
  queryOptions?: Omit<BuildHrefOptions, 'query'>;
  resetQuery?: boolean;
  replace?: boolean;
}

function isModifiedEvent(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  );
}

/** 语义化 History 链接基元：默认保留当前查询参数并支持原生新标签页打开。 */
export function Link({
  to,
  queryOptions,
  resetQuery,
  replace = false,
  onClick,
  target,
  ...rest
}: LinkProps) {
  const { route } = useRouter();
  const href = buildHref(to, {
    ...queryOptions,
    ...(resetQuery === undefined ? {} : { resetQuery }),
    query: route.query,
  });

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      (target && target !== '_self') ||
      isModifiedEvent(event)
    ) {
      return;
    }
    event.preventDefault();
    if (replace) replaceHistory(href);
    else pushHistory(href);
  }

  return <a {...rest} href={href} target={target} onClick={handleClick} />;
}
