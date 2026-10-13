import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scenarios } from './environment.js';
import { fileReady } from './handshake.js';

export function parallelProbe(id: string, rendezvous: string) {
  const scenario = scenarios();
  scenario(`parallel-${id}`, async (env) => {
    await writeFile(join(env.home, 'identity'), id);
    await writeFile(
      join(rendezvous, `${id}.ready`),
      JSON.stringify({ home: env.home, pid: process.pid }),
    );
    await fileReady(join(rendezvous, `${id}.continue`));
    assert.ok(env.home.startsWith(env.directory));
  });
}
