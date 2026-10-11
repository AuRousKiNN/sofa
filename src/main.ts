#!/usr/bin/env node
import { withGlobalConfiguration } from './bootstrap.js';
import { runCli } from './modules/cli/index.js';

process.exitCode = runCli(process.argv.slice(2), { withGlobalConfiguration });
