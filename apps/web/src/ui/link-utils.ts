import type { MouseEvent } from 'react';

/**
 * 判断鼠标点击是否为普通左键点击（无修饰键），用于决定是否拦截 SPA 路由导航。
 * 中键点击或按住 Cmd/Ctrl/Shift/Alt 时返回 false，保留浏览器原生新标签页/窗口行为。
 */
export function isPlainLeftClick(event: MouseEvent<HTMLElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}
