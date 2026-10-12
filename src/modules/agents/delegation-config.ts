import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse } from 'smol-toml';
import type {
  AgentRole,
  SubagentConfiguration,
} from '../../workflow-contract.js';
import type { CodexSubagentPolicy } from './types.js';
import { object, string } from './protocol.js';

/** 按执行工作树读取并固定角色声明；实际权限效果仍由 runtime 和手动验收确认。 */
export function delegationConfiguration(
  role: AgentRole,
  workspace: string,
  input: SubagentConfiguration,
): {
  policy: CodexSubagentPolicy;
  source: string | null;
  contents: string | null;
} {
  if (
    !Number.isSafeInteger(input.max_concurrent) ||
    input.max_concurrent < 1 ||
    input.max_concurrent > 6
  )
    throw new TypeError('调查委派并发上限必须为 1–6');
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(input.role))
    throw new TypeError('调查角色名无效');
  const policy = {
    enabled: input.enabled,
    maxConcurrent: input.max_concurrent,
    role: input.role,
  };
  if (!input.enabled) return { policy, source: null, contents: null };
  if (!['planner', 'scout', 'decomposer'].includes(role))
    throw new Error(`${role} 禁止调查委派`);
  const root = realpathSync(workspace);
  const expected = join(root, '.codex', 'agents');
  if (isAbsolute(input.config_file) || input.config_file.includes('\0'))
    throw new TypeError('调查角色文件必须使用工作树相对路径');
  const source = realpathSync(resolve(root, input.config_file));
  const rel = relative(expected, source);
  if (
    !rel ||
    rel === '..' ||
    rel.startsWith('..' + sep) ||
    isAbsolute(rel) ||
    basename(source) !== `${input.role}.toml` ||
    !statSync(source).isFile()
  )
    throw new Error(
      '调查角色文件必须位于执行工作树 .codex/agents 下且文件名匹配角色',
    );
  const contents = readFileSync(source, 'utf8');
  const parsed: unknown = parse(contents);
  const config = object(parsed, '调查角色配置');
  if (
    config.name !== input.role ||
    config.sandbox_mode !== 'read-only' ||
    config.approval_policy !== 'on-request' ||
    config.approvals_reviewer !== 'auto_review' ||
    config.web_search !== 'disabled'
  )
    throw new Error(
      '调查角色必须声明匹配名称、只读、auto_review 及禁用 web_search',
    );
  if (object(config.agents, '调查角色 agents').enabled !== false)
    throw new Error('调查子代理必须声明 agents.enabled=false，禁止递归');
  string(config.model, '调查角色 model');
  const effort = string(config.model_reasoning_effort, '调查角色推理等级');
  if (
    ![
      'none',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultra',
    ].includes(effort)
  )
    throw new Error('调查角色推理等级无效');
  const instructions = string(config.developer_instructions, '调查角色指令')
    .toLowerCase()
    .replace(/\s+/g, ' ');
  for (const required of [
    'sofa_recon_ok',
    'do not load or invoke the sofa orchestrator skill',
    'do not create, resume, message, or otherwise operate subagents',
  ])
    if (!instructions.includes(required))
      throw new Error(`调查角色缺少必要指令：${required}`);
  // 若当前工作树已有 SOFA skill，必须在子角色中明确禁用；尚未交付的 skill 不凭空要求存在。
  const orchestrator = join(root, '.agents', 'skills', 'sofa', 'SKILL.md');
  let skillDisabled = false;
  if (config.skills !== undefined) {
    const entries = object(config.skills, '调查角色 skills').config;
    if (!Array.isArray(entries)) throw new Error('调查角色 skills.config 无效');
    for (const entry of entries) {
      const row = object(entry, 'skill');
      if (typeof row.path !== 'string' || !isAbsolute(row.path))
        throw new Error('调查角色 skill 路径必须绝对，保证配置快照的路径语义');
      if (
        existsSync(orchestrator) &&
        existsSync(row.path) &&
        realpathSync(row.path) === realpathSync(orchestrator) &&
        row.enabled === false
      )
        skillDisabled = true;
    }
  }
  if (existsSync(orchestrator) && !skillDisabled)
    throw new Error(
      '调查角色必须在 skills.config 中禁用当前 SOFA orchestrator skill',
    );
  const sha256 = createHash('sha256').update(contents).digest('hex');
  return {
    policy: { ...policy, configFile: source, configSha256: sha256 },
    source,
    contents,
  };
}
