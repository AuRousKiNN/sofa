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
export type {
  ReasoningEffort,
  AgentRole,
  SubagentConfiguration,
  AgentConfiguration,
  QualityCheckConfiguration,
  EffectiveConfiguration,
} from '../../workflow-contract.js';
import type { EffectiveConfiguration } from '../../workflow-contract.js';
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
