import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// 未打包时从本模块位置回退：src/modules/assets -> src/，dist/modules/assets -> dist/。
const moduleRoot = fileURLToPath(new URL('../../', import.meta.url));
const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';

/**
 * 打包入口由 esbuild banner 在模块求值前写入 dist 根；直接导入未打包模块或
 * tsx 源码入口时使用模块相对回退，避免依赖入口模块体的执行顺序。
 */
export function distRoot(): string {
  return (
    (globalThis as typeof globalThis & { __SOFA_DIST_ROOT__?: string })
      .__SOFA_DIST_ROOT__ ?? moduleRoot
  );
}

export function schemaFile(): string {
  return join(distRoot(), 'modules/history/schema.sql');
}

export function promptsDirectory(): string {
  return join(distRoot(), 'modules/agents/prompts');
}

export function promptFile(name: string): string {
  return join(promptsDirectory(), name);
}

export function guideFile(name: string): string {
  return join(distRoot(), 'modules/agents/guides', name);
}

export function backgroundMainFile(): string {
  return join(distRoot(), `background-main.${extension}`);
}

/** 打包后的 supervisor 在 dist 根；兼容未打包模块或源码布局。 */
export function supervisorFile(): string {
  const bundled = join(distRoot(), `supervisor.${extension}`);
  return existsSync(bundled)
    ? bundled
    : join(distRoot(), 'modules/background', `supervisor.${extension}`);
}

export function webRoot(): string {
  return join(distRoot(), 'web');
}
