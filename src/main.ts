#!/usr/bin/env node
import { runCli } from './modules/console/index.js';
process.exitCode = await runCli(process.argv.slice(2));
