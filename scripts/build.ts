import { cpSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
const root = fileURLToPath(new URL('../', import.meta.url));
rmSync(join(root, 'dist'), { recursive: true, force: true });
const result = spawnSync(
  process.execPath,
  [join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json'],
  { cwd: root, stdio: 'inherit' },
);
if (result.error) throw result.error;
if (result.status !== 0)
  throw new Error(`构建失败：${result.status ?? result.signal}`);
cpSync(
  join(root, 'src/modules/history/schema.sql'),
  join(root, 'dist/modules/history/schema.sql'),
);

for (const directory of ['modules/agents/prompts', 'modules/agents/guides'])
  cpSync(join(root, 'src', directory), join(root, 'dist', directory), {
    recursive: true,
  });

// 入口在 dist 根；banner 在打包模块求值前写入资源根。
const temporaryRoot = join(root, 'dist/.bundle');
rmSync(temporaryRoot, { recursive: true, force: true });
mkdirSync(temporaryRoot, { recursive: true });
function bundle(entry: string, name: string): void {
  const output = join(temporaryRoot, name);
  buildSync({
    entryPoints: [entry],
    outfile: output,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['fs-native-extensions'],
    sourcemap: true,
    banner: {
      js: 'globalThis.__SOFA_DIST_ROOT__ = import.meta.dirname;',
    },
    logLevel: 'warning',
  });
  renameSync(output, join(root, 'dist', name));
  renameSync(`${output}.map`, join(root, 'dist', `${name}.map`));
}
bundle(join(root, 'dist/main.js'), 'main.js');
bundle(join(root, 'dist/background-main.js'), 'background-main.js');
bundle(join(root, 'dist/modules/background/supervisor.js'), 'supervisor.js');
rmSync(temporaryRoot, { recursive: true, force: true });

const frontend = spawnSync(
  process.execPath,
  [
    join(root, 'node_modules/vite/bin/vite.js'),
    'build',
    '--config',
    'apps/web/vite.config.ts',
  ],
  { cwd: root, stdio: 'inherit' },
);
if (frontend.error) throw frontend.error;
if (frontend.status !== 0)
  throw new Error(`前端构建失败：${frontend.status ?? frontend.signal}`);
