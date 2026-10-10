import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
for (const scope of ['global', 'project']) {
  const source = join(root, 'src/modules/storage/migrations', scope);
  const target = join(root, 'dist/modules/storage/migrations', scope);
  rmSync(target, { recursive: true, force: true });
  for (const directory of readdirSync(source)) {
    const destination = join(target, directory);
    mkdirSync(destination, { recursive: true });
    cpSync(
      join(source, directory, 'migration.sql'),
      join(destination, 'migration.sql'),
    );
  }
}
