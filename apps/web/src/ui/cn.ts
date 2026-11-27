export type ClassValue = string | false | null | undefined;

/** 极简类名拼接工具，过滤空值与多余空白。 */
export function cn(...inputs: readonly ClassValue[]): string {
  const tokens: string[] = [];
  for (const input of inputs) {
    if (!input) continue;
    const trimmed = input.trim();
    if (trimmed.length > 0) {
      tokens.push(trimmed);
    }
  }
  return tokens.join(' ');
}
