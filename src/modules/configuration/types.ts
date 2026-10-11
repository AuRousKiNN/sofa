export type ConfigurationValue =
  | string
  | number
  | boolean
  | null
  | readonly ConfigurationValue[]
  | ConfigurationObject;
export interface ConfigurationObject {
  readonly [key: string]: ConfigurationValue;
}
export type ConfigurationLayer = 'global' | 'project';
export type ConfigurationSource = ConfigurationLayer | 'parameters';
export type ReasoningEffort =
  'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
export type AgentRole =
  'planner' | 'decomposer' | 'builder' | 'scout' | 'reviewer' | 'documenter';
export interface SubagentConfiguration {
  readonly enabled: boolean;
  readonly max_concurrent: number;
  readonly role: string;
  readonly config_file: string;
}
export interface AgentConfiguration {
  readonly model: string;
  readonly thinking: ReasoningEffort;
  readonly subagents: SubagentConfiguration;
  /** null 为不限制业务写入；[] 为业务只读。保护路径另行约束。 */
  readonly writes: readonly string[] | null;
}
export interface QualityCheckConfiguration {
  readonly argv: readonly string[];
  readonly area: 'frontend' | 'backend';
  readonly operation: 'lint' | 'typecheck' | 'build';
  readonly timeout_seconds: number;
}
export interface EffectiveConfiguration {
  readonly defaults: AgentConfiguration & {
    readonly protected_files: readonly string[];
  };
  readonly agents: Readonly<Record<AgentRole, AgentConfiguration>>;
  readonly codex: {
    readonly fast_mode: boolean;
    readonly auth: 'cli' | 'api_key';
    readonly approval_mode: 'auto_review';
    readonly turn_timeout_s: number;
    readonly startup_timeout_s: number;
    readonly shutdown_grace_s: number;
    readonly command_network_access: false;
  };
  readonly quality: {
    readonly checks: Readonly<Record<string, QualityCheckConfiguration>>;
    readonly not_applicable: Readonly<Record<string, string>>;
  };
  readonly workspace: { readonly prepare: readonly (readonly string[])[] };
}
export interface ConfigurationQuery {
  /** 未配置的字段不出现在 values 中。来源按叶字段返回。 */
  readonly values: ConfigurationObject;
  readonly sources: Readonly<Record<string, ConfigurationSource>>;
}
export interface ConfigurationSnapshot {
  readonly values: EffectiveConfiguration;
  readonly sources: Readonly<Record<string, ConfigurationSource>>;
}
export class ConfigurationError extends Error {
  constructor(
    readonly key: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`配置 ${key || '<root>'}：${message}`, options);
    this.name = 'ConfigurationError';
  }
}
