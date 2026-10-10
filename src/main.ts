#!/usr/bin/env node
import { runCli } from './modules/cli/index.js';

process.exitCode = runCli(process.argv.slice(2));
