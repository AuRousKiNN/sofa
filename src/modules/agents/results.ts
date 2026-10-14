import type { Role } from '../settings/index.js';
export type RoleResult =
  | {
      role: 'scout';
      summary: string;
      findings: { finding: string; evidence: string[] }[];
    }
  | { role: 'planner'; summary: string; specPath: string; files: string[] }
  | { role: 'documenter'; summary: string; files: string[] }
  | {
      role: 'builder';
      summary: string;
      files: string[];
      scopeExtensions: string[];
      remainingIssues: string[];
    }
  | { role: 'reviewer'; summary: string; approved: boolean; issues: string[] };
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('需要 JSON 对象');
  return Object.fromEntries(Object.entries(value));
}
export function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0'))
    throw new Error(`${field} 必须是非空字符串`);
  return value;
}
function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${field} 必须是字符串数组`);
  return value.map((item: unknown) => text(item, field));
}
export const contracts: Record<Role, string> = {
  scout:
    '{"summary":"摘要","findings":[{"finding":"发现","evidence":["可核查依据"]}]}',
  planner:
    '{"summary":"摘要","specPath":"规格相对路径","files":["规格及任务文档相对路径"]}',
  documenter: '{"summary":"摘要","files":["文档相对路径"]}',
  builder:
    '{"summary":"摘要","files":["改动路径"],"scopeExtensions":["扩展原因"],"remainingIssues":["遗留问题"]}',
  reviewer: '{"summary":"摘要","approved":true,"issues":["具体问题"]}',
};
/** 扫描平衡对象，兼容说明文字与围栏；不把字符串中的括号当边界。 */
export function parseResult(role: Role, reply: string): RoleResult {
  const errors: string[] = [];
  for (let start = 0; start < reply.length; start++) {
    if (reply[start] !== '{') continue;
    let depth = 0,
      quoted = false,
      escaped = false;
    for (let end = start; end < reply.length; end++) {
      const char = reply[end];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{') depth++;
      else if (char === '}' && --depth === 0) {
        try {
          const raw: unknown = JSON.parse(reply.slice(start, end + 1));
          return validateResult(role, raw);
        } catch (cause) {
          errors.push(String(cause));
        }
        start = end;
        break;
      }
    }
  }
  throw new Error(errors.join('；') || '回复中没有完整 JSON 对象');
}
export function validateResult(role: Role, value: unknown): RoleResult {
  const raw = object(value);
  const summary = text(raw.summary, 'summary');
  switch (role) {
    case 'scout': {
      if (!Array.isArray(raw.findings)) throw new Error('findings 必须是数组');
      const findings = raw.findings.map((value: unknown) => {
        const item = object(value);
        const evidence = strings(item.evidence, 'evidence');
        if (!evidence.length) throw new Error('每条发现需要依据');
        return { finding: text(item.finding, 'finding'), evidence };
      });
      return { role, summary, findings };
    }
    case 'planner':
      return {
        role,
        summary,
        specPath: text(raw.specPath, 'specPath'),
        files: strings(raw.files, 'files'),
      };
    case 'documenter':
      return { role, summary, files: strings(raw.files, 'files') };
    case 'builder':
      return {
        role,
        summary,
        files: strings(raw.files, 'files'),
        scopeExtensions: strings(raw.scopeExtensions, 'scopeExtensions'),
        remainingIssues: strings(raw.remainingIssues, 'remainingIssues'),
      };
    case 'reviewer': {
      if (typeof raw.approved !== 'boolean')
        throw new Error('approved 必须是布尔值');
      return {
        role,
        summary,
        approved: raw.approved,
        issues: strings(raw.issues, 'issues'),
      };
    }
  }
}
