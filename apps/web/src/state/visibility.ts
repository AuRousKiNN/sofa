/** 读取当前文档隐藏状态；非浏览器环境安全返回 false。 */
export function readDocumentHidden(): boolean {
  return typeof document !== 'undefined' ? Boolean(document.hidden) : false;
}

/** 订阅页面可见性变化并立即同步一次当前状态，返回取消订阅函数。 */
export function subscribeVisibilityChange(
  onChange: (hidden: boolean) => void,
): () => void {
  if (typeof document === 'undefined') {
    return () => {};
  }
  const handleVisibility = () => {
    onChange(Boolean(document.hidden));
  };
  handleVisibility();
  document.addEventListener('visibilitychange', handleVisibility);
  return () => {
    document.removeEventListener('visibilitychange', handleVisibility);
  };
}
