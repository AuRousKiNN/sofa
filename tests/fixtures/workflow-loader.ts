import assert from 'node:assert/strict';
import { createWorkflows } from '../../dist/modules/workflows/index.js';

const globalDirectory = process.argv[2];
const projectDirectory = process.argv[3];
const reference = process.argv[4];
assert.ok(globalDirectory && projectDirectory && reference);
const workflow = await createWorkflows({
  globalDirectory,
  projectDirectory,
}).load(reference);
const parsed = await workflow.parse(process.argv.slice(5));
console.log(await workflow.entry({}, parsed.input));
