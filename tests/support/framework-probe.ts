import assert from 'node:assert/strict';
import { writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { scenarios } from './environment.js';

const mode = process.env.SOFA_TEST_PROBE;
const scenario = scenarios(async (env) => {
  console.log(`probe-directory=${env.directory}`);
  await writeFile(join(env.repo, 'baseline'), 'clean');
});
scenario('probe-first', async (env) => {
  await writeFile(join(env.repo, 'baseline'), 'dirty');
  await env.command(process.execPath, ['-e', 'console.log("probe-output")']);
  if (mode === 'assert') assert.fail('expected assertion failure');
  if (mode === 'restore')
    await rm(join(env.directory, 'baseline'), { recursive: true });
  if (mode === 'cleanup')
    env.own(() => {
      throw new Error('expected cleanup failure');
    });
});
scenario('probe-second', async (env) => {
  assert.equal(await readFile(join(env.repo, 'baseline'), 'utf8'), 'clean');
});
scenario('probe-third', async (env) => {
  assert.equal(await readFile(join(env.repo, 'baseline'), 'utf8'), 'clean');
});
