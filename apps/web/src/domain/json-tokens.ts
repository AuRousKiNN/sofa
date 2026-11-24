export type JsonTokenKind =
  | 'key'
  | 'string'
  | 'number'
  | 'boolean'
  | 'null'
  | 'punctuation'
  | 'whitespace';

export interface JsonToken {
  readonly kind: JsonTokenKind;
  readonly value: string;
}

export interface JsonLine {
  readonly lineNumber: number;
  readonly tokens: readonly JsonToken[];
}

export interface JsonTopLevelEntry {
  readonly key: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly valueKind: 'object' | 'array' | 'primitive';
  readonly collapsible: boolean;
}

function isWhitespaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isPunctuationChar(ch: string): boolean {
  return (
    ch === '{' ||
    ch === '}' ||
    ch === '[' ||
    ch === ']' ||
    ch === ':' ||
    ch === ','
  );
}

function isDigitChar(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function scanStringEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '"') {
      return i + 1;
    }
    i += 1;
  }
  return text.length;
}

function scanNumberEnd(text: string, start: number): number | null {
  let i = start;
  if (text.charAt(i) === '-') {
    i += 1;
  }
  if (i >= text.length || !isDigitChar(text.charAt(i))) {
    return null;
  }
  while (i < text.length && isDigitChar(text.charAt(i))) {
    i += 1;
  }
  if (text.charAt(i) === '.' && isDigitChar(text.charAt(i + 1))) {
    i += 1;
    while (i < text.length && isDigitChar(text.charAt(i))) {
      i += 1;
    }
  }
  if (text.charAt(i) === 'e' || text.charAt(i) === 'E') {
    let exp = i + 1;
    if (text.charAt(exp) === '+' || text.charAt(exp) === '-') {
      exp += 1;
    }
    if (isDigitChar(text.charAt(exp))) {
      i = exp;
      while (i < text.length && isDigitChar(text.charAt(i))) {
        i += 1;
      }
    }
  }
  return i;
}

function matchKeywordAt(text: string, start: number, keyword: string): boolean {
  if (!text.startsWith(keyword, start)) return false;
  const next = text.charAt(start + keyword.length);
  if (!next) return true;
  return isWhitespaceChar(next) || isPunctuationChar(next);
}

function isFollowedByColon(text: string, index: number): boolean {
  let i = index;
  while (i < text.length && isWhitespaceChar(text.charAt(i))) {
    i += 1;
  }
  return text.charAt(i) === ':';
}

/** 格式化任意只读 JSON 数据为 2 空格缩进文本。 */
export function formatJsonText(value: unknown): string {
  if (value === undefined) return 'null';
  return JSON.stringify(value, null, 2) ?? 'null';
}

/**
 * 零依赖只读 JSON 词法分词器：
 * 无损拆分为 typed Token 数组（key/string/number/boolean/null/punctuation/whitespace），
 * 供 React 元素安全渲染，绝不使用 dangerouslySetInnerHTML。
 */
export function tokenizeJson(text: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text.charAt(i);

    if (isWhitespaceChar(ch)) {
      let end = i + 1;
      while (end < text.length && isWhitespaceChar(text.charAt(end))) {
        end += 1;
      }
      tokens.push({ kind: 'whitespace', value: text.slice(i, end) });
      i = end;
      continue;
    }

    if (isPunctuationChar(ch)) {
      let end = i + 1;
      while (end < text.length && isPunctuationChar(text.charAt(end))) {
        end += 1;
      }
      tokens.push({ kind: 'punctuation', value: text.slice(i, end) });
      i = end;
      continue;
    }

    if (ch === '"') {
      const end = scanStringEnd(text, i);
      const kind: JsonTokenKind = isFollowedByColon(text, end)
        ? 'key'
        : 'string';
      tokens.push({ kind, value: text.slice(i, end) });
      i = end;
      continue;
    }

    if (ch === '-' || isDigitChar(ch)) {
      const end = scanNumberEnd(text, i);
      if (end !== null) {
        tokens.push({ kind: 'number', value: text.slice(i, end) });
        i = end;
        continue;
      }
    }

    if (matchKeywordAt(text, i, 'true')) {
      tokens.push({ kind: 'boolean', value: 'true' });
      i += 4;
      continue;
    }

    if (matchKeywordAt(text, i, 'false')) {
      tokens.push({ kind: 'boolean', value: 'false' });
      i += 5;
      continue;
    }

    if (matchKeywordAt(text, i, 'null')) {
      tokens.push({ kind: 'null', value: 'null' });
      i += 4;
      continue;
    }

    // 容错处理非标准文本片段，确保拼接无损
    let end = i + 1;
    while (
      end < text.length &&
      !isWhitespaceChar(text.charAt(end)) &&
      !isPunctuationChar(text.charAt(end)) &&
      text.charAt(end) !== '"'
    ) {
      end += 1;
    }
    tokens.push({ kind: 'punctuation', value: text.slice(i, end) });
    i = end;
  }

  return tokens;
}

/** 将词法 Token 按换行符切分为逐行结构，便于行号与顶层折叠渲染。 */
export function tokenizeJsonLines(text: string): JsonLine[] {
  const tokens = tokenizeJson(text);
  const lines: JsonToken[][] = [[]];

  for (const token of tokens) {
    if (token.kind !== 'whitespace' || !token.value.includes('\n')) {
      lines[lines.length - 1]?.push(token);
      continue;
    }
    const parts = token.value.split('\n');
    for (let idx = 0; idx < parts.length; idx += 1) {
      const part = parts[idx];
      if (part !== undefined && part.length > 0) {
        lines[lines.length - 1]?.push({ kind: 'whitespace', value: part });
      }
      if (idx < parts.length - 1) {
        lines.push([]);
      }
    }
  }

  return lines.map((lineTokens, index) => ({
    lineNumber: index + 1,
    tokens: lineTokens,
  }));
}

function unquoteJsonKey(rawKeyToken: string): string {
  try {
    const parsed: unknown = JSON.parse(rawKeyToken);
    return typeof parsed === 'string' ? parsed : rawKeyToken;
  } catch {
    return rawKeyToken.slice(1, -1);
  }
}

/** 提取根 JSON 对象的顶层字段位置元数据，用于顶层折叠与跳转导航。 */
export function extractTopLevelJsonEntries(text: string): JsonTopLevelEntry[] {
  const lines = tokenizeJsonLines(text);
  const entries: JsonTopLevelEntry[] = [];

  let depth = 0;
  let rootIsObject = false;
  let current: {
    key: string;
    startLine: number;
    valueKind: 'object' | 'array' | null;
    awaitingColon: boolean;
    awaitingValue: boolean;
  } | null = null;

  for (const line of lines) {
    for (const token of line.tokens) {
      if (token.kind === 'whitespace') continue;

      if (depth === 0 && token.kind === 'punctuation') {
        if (token.value.startsWith('{')) {
          rootIsObject = true;
        }
      }

      if (rootIsObject && depth === 1 && token.kind === 'key' && !current) {
        current = {
          key: unquoteJsonKey(token.value),
          startLine: line.lineNumber,
          valueKind: null,
          awaitingColon: true,
          awaitingValue: false,
        };
        continue;
      }

      if (token.kind === 'punctuation') {
        for (const ch of token.value) {
          if (current !== null && depth === 1) {
            if (current.awaitingColon && ch === ':') {
              current.awaitingColon = false;
              current.awaitingValue = true;
              continue;
            }
            if (current.awaitingValue && (ch === '{' || ch === '[')) {
              current.valueKind = ch === '{' ? 'object' : 'array';
              current.awaitingValue = false;
              depth += 1;
              continue;
            }
          }

          if (ch === '{' || ch === '[') {
            depth += 1;
          } else if (ch === '}' || ch === ']') {
            const prevDepth = depth;
            depth = Math.max(0, depth - 1);
            if (
              prevDepth === 2 &&
              depth === 1 &&
              current !== null &&
              current.valueKind !== null
            ) {
              entries.push({
                key: current.key,
                startLine: current.startLine,
                endLine: line.lineNumber,
                valueKind: current.valueKind,
                collapsible: line.lineNumber > current.startLine,
              });
              current = null;
            }
          }
        }
        continue;
      }

      if (current !== null && depth === 1 && current.awaitingValue) {
        entries.push({
          key: current.key,
          startLine: current.startLine,
          endLine: line.lineNumber,
          valueKind: 'primitive',
          collapsible: false,
        });
        current = null;
      }
    }
  }

  return entries;
}
