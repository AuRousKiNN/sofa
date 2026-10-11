import type { ConfigurationObject } from './types.js';

// 配置模板的初始运行参数；提示词、颜色、资料目录继续由源码/宿主管理。
export const initialConfiguration: ConfigurationObject = {
  defaults: {
    model: 'gpt-6-sol',
    thinking: 'medium',
    writes: null,
    subagents: {
      enabled: false,
      max_concurrent: 6,
      role: 'sofa_recon',
      config_file: '.codex/agents/sofa_recon.toml',
    },
    protected_files: ['.sofa/', '.codex/agents/'],
  },
  codex: {
    fast_mode: false,
    auth: 'cli',
    approval_mode: 'auto_review',
    turn_timeout_s: 2400,
    startup_timeout_s: 30,
    shutdown_grace_s: 10,
    command_network_access: false,
  },
  agents: {
    planner: {
      model: 'gpt-6-astra',
      thinking: 'xhigh',
      subagents: { enabled: true },
      writes: ['specs/'],
    },
    decomposer: {
      model: 'gpt-6-astra',
      thinking: 'high',
      subagents: { enabled: true },
      writes: ['specs/*/spec.tickets/**'],
    },
    builder: { model: 'gpt-6.1-sol', thinking: 'high' },
    scout: {
      model: 'gpt-6-sol',
      thinking: 'high',
      subagents: { enabled: true },
      writes: [],
    },
    reviewer: { model: 'gpt-6.1-sol', thinking: 'xhigh', writes: [] },
    documenter: { model: 'gpt-6-sol', thinking: 'medium', writes: [] },
  },
  quality: {
    checks: Object.fromEntries(
      ['test', 'lint', 'typecheck', 'build'].map((name) => [
        name,
        {
          argv: [
            'echo',
            `PLACEHOLDER ${name}: configure quality.checks.${name}.argv`,
          ],
          area: 'backend',
          operation: name === 'test' ? 'build' : name,
          timeout_seconds: name === 'test' ? 600 : 120,
        },
      ]),
    ),
    not_applicable: {},
  },
  workspace: { prepare: [] },
};
