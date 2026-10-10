import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const repositoryPath = fileURLToPath(new URL('../', import.meta.url));

export function runNode(args: readonly string[], cwd: string) {
  const result = spawnSync(process.execPath, [...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  return result;
}

export function successfulNode(args: readonly string[], cwd: string): string {
  const result = runNode(args, cwd);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}
