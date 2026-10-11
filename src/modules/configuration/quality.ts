import type { QualityConfiguration } from '../../workflow-contract.js';
import { freeze, validateQualityStructure } from './schema.js';
import { ConfigurationError } from './types.js';

export function validateQualityConfiguration(
  value: unknown,
): QualityConfiguration {
  validateQualityStructure(value);
  const quality = freeze(structuredClone(value));
  const checks = quality.checks;
  const excluded = quality.not_applicable;
  if (Object.hasOwn(excluded, 'test'))
    throw new ConfigurationError(
      'quality.not_applicable.test',
      'test 为必跑检查，不能声明不适用',
    );
  for (const name of Object.keys(excluded))
    if (!Object.hasOwn(checks, name))
      throw new ConfigurationError(
        `quality.not_applicable.${name}`,
        '必须引用已登记检查',
      );
  for (const name of ['test', 'lint', 'typecheck', 'build'])
    if (!Object.hasOwn(checks, name))
      throw new ConfigurationError(
        `quality.checks.${name}`,
        '缺少必需检查；不适用须保留登记并填写理由',
      );
  for (const [name, spec] of Object.entries(checks)) {
    if (Object.hasOwn(excluded, name)) continue;
    if (
      spec.argv[0]?.split('/').at(-1) === 'echo' &&
      spec.argv.slice(1).some((arg) => /^\s*placeholder\b/i.test(arg))
    )
      throw new ConfigurationError(
        `quality.checks.${name}.argv`,
        '仍为占位命令，必须配置真实检查',
      );
  }
  return quality;
}
