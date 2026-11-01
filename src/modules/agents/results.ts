import type { Role } from '../settings/index.js';
export interface IssueReference {
  url: string;
  title: string;
}
export interface ReviewAxis {
  report: string;
  summary: string;
  findings: { finding: string; evidence: string[]; blocking: boolean }[];
}
export interface RetroResult {
  role: 'retro';
  summary: string;
  report: string;
  findings: {
    severity: string;
    finding: string;
    evidence: { threadId: string; turnId: string; itemId: string }[];
  }[];
}
export type RoleResult =
  | RetroResult
  | {
      role: 'scout';
      summary: string;
      findings: { finding: string; evidence: string[] }[];
    }
  | { role: 'planner'; summary: string; issue: IssueReference }
  | {
      role: 'decomposer';
      summary: string;
      tasks: {
        issue: IssueReference;
        parent: string | null;
        blockedBy: string[];
      }[];
    }
  | {
      role: 'builder';
      commitMessage: string;
      summary: string;
      scopeExtensions: string[];
      remainingIssues: string[];
    }
  | {
      role: 'reviewer';
      summary: string;
      approved: boolean;
      standards: ReviewAxis;
      spec: ReviewAxis;
    };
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
  retro:
    '{"summary":"摘要","report":"实际报告正文，含调查结论及取证限制","findings":[{"severity":"保留你给出的严重程度，按严重程度排序","finding":"建议","evidence":[{"threadId":"线程","turnId":"轮次","itemId":"条目"}]}]}',
  scout:
    '{"summary":"摘要","findings":[{"finding":"发现","evidence":["可核查依据"]}]}',
  planner:
    '{"summary":"摘要","issue":{"url":"https://github.com/owner/repo/issues/1","title":"规格标题"}}',
  decomposer:
    '{"summary":"摘要","tasks":[{"issue":{"url":"https://github.com/owner/repo/issues/2","title":"任务标题"},"parent":"https://github.com/owner/repo/issues/1","blockedBy":[]}]}',
  builder:
    '{"summary":"摘要","commitMessage":"本轮提交消息","scopeExtensions":["扩展原因"],"remainingIssues":["遗留问题"]}',
  reviewer:
    '{"summary":"摘要","approved":true,"standards":{"report":"Standards 子 agent 的最终文字报告，原样保留","summary":"规范结论","findings":[{"finding":"问题或建议","evidence":["规则与代码依据"],"blocking":false}]},"spec":{"report":"Spec 子 agent 的最终文字报告，原样保留","summary":"规格结论","findings":[]}}',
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
          if (role === 'reviewer') {
            const result = object(raw);
            for (const axis of ['standards', 'spec'])
              text(object(result[axis]).report, `${axis}.report`);
          }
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
    case 'retro': {
      if (!Array.isArray(raw.findings)) throw new Error('findings 必须是数组');
      const findings = raw.findings.map((value: unknown) => {
        const item = object(value);
        if (!Array.isArray(item.evidence) || !item.evidence.length)
          throw new Error('建议必须有会话引用');
        return {
          severity: text(item.severity, 'severity'),
          finding: text(item.finding, 'finding'),
          evidence: item.evidence.map((value: unknown) => {
            const ref = object(value);
            return {
              threadId: text(ref.threadId, 'threadId'),
              turnId: text(ref.turnId, 'turnId'),
              itemId: text(ref.itemId, 'itemId'),
            };
          }),
        };
      });
      return { role, summary, report: text(raw.report, 'report'), findings };
    }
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
        issue: issueReference(raw.issue),
      };
    case 'decomposer': {
      if (!Array.isArray(raw.tasks) || !raw.tasks.length)
        throw new Error('tasks 必须是非空数组');
      const tasks = raw.tasks.map((value: unknown) => {
        const item = object(value);
        return {
          issue: issueReference(item.issue),
          parent: item.parent === null ? null : issueUrl(item.parent),
          blockedBy: strings(item.blockedBy, 'blockedBy').map(issueUrl),
        };
      });
      if (new Set(tasks.map((task) => task.issue.url)).size !== tasks.length)
        throw new Error('任务 issue 重复');
      return { role, summary, tasks };
    }
    case 'builder':
      return {
        commitMessage: text(raw.commitMessage, 'commitMessage'),
        role,
        summary,
        scopeExtensions: strings(raw.scopeExtensions, 'scopeExtensions'),
        remainingIssues: strings(raw.remainingIssues, 'remainingIssues'),
      };
    case 'reviewer': {
      if (typeof raw.approved !== 'boolean')
        throw new Error('approved 必须是布尔值');
      const standards = reviewAxis(raw.standards),
        spec = reviewAxis(raw.spec);
      if (
        raw.approved &&
        [...standards.findings, ...spec.findings].some(
          (finding) => finding.blocking,
        )
      )
        throw new Error('存在阻塞问题时 approved 必须为 false');
      return { role, summary, approved: raw.approved, standards, spec };
    }
  }
}

function issueReference(value: unknown): IssueReference {
  const raw = object(value);
  return { url: issueUrl(raw.url), title: text(raw.title, 'issue.title') };
}
function issueUrl(value: unknown): string {
  const url = text(value, 'issue.url');
  if (
    !/^https:\/\/[^/\s?#]+\/[^/\s?#]+\/[^/\s?#]+\/issues\/[1-9]\d*$/.test(url)
  )
    throw new Error('issue.url 必须是完整 GitHub issue URL');
  return url;
}

function reviewAxis(value: unknown): ReviewAxis {
  const raw = object(value);
  if (!Array.isArray(raw.findings)) throw new Error('findings 必须是数组');
  const findings = raw.findings.map((value: unknown) => {
    const item = object(value),
      evidence = strings(item.evidence, 'evidence');
    if (!evidence.length || typeof item.blocking !== 'boolean')
      throw new Error('审查问题必须有依据及 blocking 判断');
    return {
      finding: text(item.finding, 'finding'),
      evidence,
      blocking: item.blocking,
    };
  });
  const summary = text(raw.summary, 'axis.summary');
  // 旧运行没有原始文字报告，恢复时用已保存的结论和依据生成可读报告。
  const report =
    raw.report === undefined
      ? [
          summary,
          ...findings.map(
            ({ finding, evidence }) => `${finding}\n${evidence.join('\n')}`,
          ),
        ].join('\n\n')
      : text(raw.report, 'axis.report');
  return { report, summary, findings };
}
