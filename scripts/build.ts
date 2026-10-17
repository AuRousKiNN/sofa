import { cpSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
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

cpSync(
  join(root, 'src/modules/agents/prompts'),
  join(root, 'dist/modules/agents/prompts'),
  { recursive: true },
);
