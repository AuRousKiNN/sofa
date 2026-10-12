#!/usr/bin/env node
import {
  maintainDelivery,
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
  maintainDelivery,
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
