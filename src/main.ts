#!/usr/bin/env node
import {
  listWorkflows,
  withConfiguration,
  withGlobalConfiguration,
  withProjects,
} from './bootstrap.js';
import { runCli } from './modules/cli/index.js';

process.exitCode = await runCli(process.argv.slice(2), {
  listWorkflows,
  withConfiguration,
  withGlobalConfiguration,
  withProjects,
});
