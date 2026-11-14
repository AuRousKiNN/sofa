import { randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { guideFile } from '../assets/index.js';

const guides = [
  'tdd.md',
  'tests.md',
  'mocking.md',
  'codebase-design.md',
  'DEEPENING.md',
  'DESIGN-IT-TWICE.md',
  'smell-baseline.md',
  'LICENSE',
];

/** 同目录原子替换，让并行角色始终读到完整文件。 */
export function syncGuides(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory())
    throw new Error(`指南目录不是普通目录：${directory}`);
  for (const name of guides) {
    const contents = readFileSync(guideFile(name));
    const temporary = join(directory, `.${name}-${randomUUID()}.tmp`);
    writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 });
    try {
      renameSync(temporary, join(directory, name));
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
