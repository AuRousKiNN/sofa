#!/usr/bin/env node
import {
  executeWorkflow,
  workflowHelp,
  queryRuns,
  queryRun,
  readRunLogFile,
  listWorkflows,
  withConfiguration,
  withGlobalConfiguration,
  withProjects,
} from './bootstrap.js';
import { runCli } from './modules/cli/index.js';

process.exitCode = await runCli(process.argv.slice(2), {
  executeWorkflow,
  workflowHelp,
  queryRuns,
  queryRun,
  readRunLogFile,
  listWorkflows,
  withConfiguration,
  withGlobalConfiguration,
  withProjects,
});
