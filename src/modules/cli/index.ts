import { once } from 'node:events';
import { resolve } from 'node:path';
import { Command, CommanderError } from 'commander';
import { withTerminalInterrupts } from './interrupts.js';
import { ConfigurationError } from '../configuration/index.js';
import type {
  Configuration,
  ConfigurationLayer,
} from '../configuration/index.js';
import { ProjectError } from '../projects/index.js';
import type { Projects } from '../projects/index.js';
import { WorkflowError } from '../workflows/index.js';
import type { WorkflowDescriptor } from '../workflows/index.js';
import { RunUsageError, runLogFiles } from '../runs/index.js';
import type {
  ExecuteRunOptions,
  RunDetails,
  RunExecutionResult,
  RunRecord,
} from '../runs/index.js';
import {
  presentDetails,
  presentEvents,
  presentProgress,
  presentResult,
} from './presentation.js';

export interface CliServices {
  maintainDelivery(options: {
    action: 'index' | 'recover' | 'sync';
    directory: string;
    runId?: string;
    executionId?: string;
  }): Promise<unknown>;
  executeWorkflow(options: ExecuteRunOptions): Promise<RunExecutionResult>;
  workflowHelp(
    startupDirectory: string,
    workflow: string,
    args: readonly string[],
  ): Promise<string>;
  queryRuns(
    directory: string,
    all: boolean,
    requiredProject: boolean,
  ): Promise<readonly RunRecord[]>;
  queryRun(runId: string): RunDetails | undefined;
  readRunLogFile(path: string): AsyncIterable<string>;
  listWorkflows(
    directory: string,
    requiredProject: boolean,
  ): Promise<readonly WorkflowDescriptor[]>;
  withGlobalConfiguration<T>(action: (configuration: Configuration) => T): T;
  withConfiguration<T>(
    directory: string,
    requiredProject: boolean,
    action: (configuration: Configuration) => T,
  ): Promise<T>;
  withProjects<T>(action: (projects: Projects) => T | Promise<T>): Promise<T>;
}
interface ConfigFlags {
  global?: boolean;
  project?: boolean;
  effective?: boolean;
  cwd?: string;
}
function queryLayer(flags: ConfigFlags): ConfigurationLayer | undefined {
  if ([flags.global, flags.project, flags.effective].filter(Boolean).length > 1)
    throw new ConfigurationError(
      '',
      '--global、--project 与 --effective 不能同时使用',
    );
  if (flags.global && flags.cwd !== undefined)
    throw new ConfigurationError('', '--global 不接受 --cwd');
  return flags.global ? 'global' : flags.project ? 'project' : undefined;
}
function mutationLayer(flags: ConfigFlags): ConfigurationLayer {
  const layer = queryLayer(flags);
  if (!layer)
    throw new ConfigurationError(
      '',
      '修改配置必须显式指定 --global 或 --project',
    );
  return layer;
}
function decode(value: string): unknown {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed;
  } catch (cause) {
    throw new ConfigurationError(
      '',
      '值必须是 JSON；字符串须带 JSON 双引号，复合值使用 JSON 对象或数组',
      { cause },
    );
  }
}
/** CLI 集中呈现结构化结果与错误，等待操作及收尾后由入口设置退出码。 */
export async function runCli(
  args: readonly string[],
  services: CliServices,
): Promise<number> {
  const startupDirectory = process.cwd();
  let exitCode = 0;
  function directory(cwd?: string): string {
    if (cwd !== undefined && (!cwd.trim() || cwd.includes('\0')))
      throw new ConfigurationError('', '--cwd 必须是有效目录路径');
    return resolve(startupDirectory, cwd ?? '.');
  }
  async function configuration<T>(
    flags: ConfigFlags,
    action: (configuration: Configuration) => T,
  ): Promise<T> {
    if (flags.global) return services.withGlobalConfiguration(action);
    return services.withConfiguration(
      directory(flags.cwd),
      flags.project === true || flags.cwd !== undefined,
      action,
    );
  }
  const program = new Command()
    .name('sofa')
    .description('SOFA：面向个人开发的软件工厂工具')
    .enablePositionalOptions()
    .helpOption('-h, --help', '显示帮助')
    .allowExcessArguments(false)
    .showHelpAfterError()
    .exitOverride();
  async function execute(options: ExecuteRunOptions): Promise<number> {
    return withTerminalInterrupts(async (interrupts) => {
      const result = await services.executeWorkflow({
        ...options,
        onProgress: presentProgress,
        signal: interrupts.signal,
        forceSignal: interrupts.forceSignal,
      });
      let details: RunDetails | undefined;
      let queryFailed = false;
      if (result.status === 'executed') {
        try {
          details = services.queryRun(result.runId);
        } catch (cause) {
          queryFailed = true;
          console.error('运行详情查询失败：', cause);
        }
      }
      const executionCode = presentResult(result, details);
      if (queryFailed) return 1;
      return result.status === 'executed' &&
        result.outcome.status === 'cancelled' &&
        result.finish?.status === 'finished' &&
        result.closure?.cleanupComplete &&
        !result.cleanupErrors.length
        ? (interrupts.exitCode() ?? executionCode)
        : executionCode;
    });
  }
  program
    .command('run <workflow> [args...]')
    .description('前台执行来源限定的工作流；参数与业务选项放在同一层')
    .passThroughOptions()
    .addHelpText(
      'after',
      '\n公共选项：--cwd、--new-worktree、--base、--branch、--worktree-dir、--run-id、--cancel-grace-ms。\n使用 sofa run <来源:工作流> --help 查看所选源码的选项。',
    )
    .action(async (workflow: string, args: string[]) => {
      const helpArgs = args.slice(
        0,
        args.indexOf('--') < 0 ? args.length : args.indexOf('--'),
      );
      if (helpArgs.includes('--help') || helpArgs.includes('-h')) {
        console.log(
          await services.workflowHelp(startupDirectory, workflow, args),
        );
        return;
      }
      const pinned =
        helpArgs.includes('--run-id') ||
        helpArgs.some((arg) => arg.startsWith('--run-id='));
      exitCode = await execute({
        startupDirectory,
        workflow,
        args,
        requireQuality:
          !/^(global|project):(scout|prompt|plan|decompose|plan-decompose)$/.test(
            workflow,
          ),
        ...(pinned &&
        /^(global|project):(quality|scout|prompt|plan|decompose|plan-decompose)$/.test(
          workflow,
        )
          ? { mode: 'create-or-reuse' as const }
          : {}),
      });
    });
  program
    .command('index')
    .description('重建执行工作树规格索引并提示未完成发布或同步')
    .option('--cwd <目录>', '选择已有执行工作树')
    .action(async (flags: { cwd?: string }) => {
      console.log(
        JSON.stringify(
          await services.maintainDelivery({
            action: 'index',
            directory: directory(flags.cwd),
          }),
          null,
          2,
        ),
      );
    });
  program
    .command('recover')
    .description('按保存并验证的内容补齐正式文档发布，不调用模型或交付 finish')
    .requiredOption('--run-id <ID>', '来源运行 ID')
    .requiredOption('--execution-id <ID>', '正式报告 execution ID')
    .action(async (flags: { runId: string; executionId: string }) => {
      findRun(flags.runId);
      console.log(
        JSON.stringify(
          await services.maintainDelivery({
            action: 'recover',
            directory: startupDirectory,
            runId: flags.runId,
            executionId: flags.executionId,
          }),
          null,
          2,
        ),
      );
    });
  program
    .command('sync')
    .description('同步确定的结束事实与已有范围验收，不重新执行 finish')
    .requiredOption('--run-id <ID>', '来源运行 ID')
    .action(async (flags: { runId: string }) => {
      findRun(flags.runId);
      console.log(
        JSON.stringify(
          await services.maintainDelivery({
            action: 'sync',
            directory: startupDirectory,
            runId: flags.runId,
          }),
          null,
          2,
        ),
      );
    });
  const history = program
    .command('runs')
    .description('查询本机运行事实，继续或重做停止的规格交付');
  for (const mode of ['resume', 'retry'] as const) {
    history
      .command(`${mode} <run-id> [request]`)
      .description(
        mode === 'resume'
          ? '从 stopped 检查点以新 ID 继续原树交付，保留已耗预算'
          : '从 stopped 检查点以新 ID 重跑 builder 及下游，保留改动并重置预算',
      )
      .option('--run-id <ID>', '指定新运行 ID（默认生成）')
      .option('--cancel-grace-ms <毫秒>', '当前终端取消宽限')
      .action(
        async (
          sourceRunId: string,
          request: string | undefined,
          flags: { runId?: string; cancelGraceMs?: string },
        ) => {
          exitCode = await execute({
            startupDirectory,
            workflow: 'global:build',
            recovery: { sourceRunId, mode },
            args: [
              ...(flags.runId === undefined ? [] : ['--run-id', flags.runId]),
              ...(flags.cancelGraceMs === undefined
                ? []
                : ['--cancel-grace-ms', flags.cancelGraceMs]),
              ...(request === undefined ? [] : ['--', request]),
            ],
          });
        },
      );
  }
  history
    .command('list')
    .description('项目内默认当前项目，项目外默认本机全部')
    .option('--all', '查询本机全部项目')
    .option('--cwd <目录>', '选择查询项目或关联工作树')
    .action(async (flags: { all?: boolean; cwd?: string }) => {
      if (flags.all && flags.cwd !== undefined)
        throw new RunUsageError('--all 与 --cwd 不能同时使用');
      const runs = await services.queryRuns(
        directory(flags.cwd),
        flags.all ?? false,
        flags.cwd !== undefined,
      );
      if (!runs.length) console.log('未发现运行');
      else {
        console.log(
          '运行 ID\t状态（持久记录）\t项目\t工作流\t开始\t执行工作树',
        );
        for (const run of runs)
          console.log(
            `${run.runId}\t${run.status}\t${run.projectId}\t${run.workflow}\t${run.startedAt}\t${run.workspacePath}`,
          );
      }
    });
  function findRun(runId: string): RunDetails {
    if (!runId.trim() || runId.includes('\0'))
      throw new RunUsageError('运行 ID 不能为空或含 NUL');
    const details = services.queryRun(runId);
    if (!details) throw new RunUsageError(`未找到运行：${runId}`);
    return details;
  }
  history
    .command('show <run-id>')
    .description('按 ID 查看持久化详情，不要求切换项目')
    .action((runId: string) => presentDetails(findRun(runId)));
  history
    .command('logs <run-id>')
    .description('按 ID 读取事件、诊断和完整 stdout/stderr；运行中显示可见内容')
    .action(async (runId: string) => {
      const details = findRun(runId);
      presentEvents(details);
      for (const file of runLogFiles(details)) {
        console.log(
          `\n--- ${file.source}（宿主 #${file.hostProcessId}）${file.path} ---`,
        );
        let last = '';
        try {
          for await (const chunk of services.readRunLogFile(file.path)) {
            if (!process.stdout.write(chunk))
              await once(process.stdout, 'drain');
            last = chunk.slice(-1);
          }
          if (last !== '\n') console.log();
        } catch (cause) {
          if (
            file.pending &&
            cause instanceof Error &&
            'code' in cause &&
            cause.code === 'ENOENT'
          ) {
            console.log(`日志尚未保存：${file.path}`);
            continue;
          }
          console.error(`日志不可读取：${file.path}`, cause);
          exitCode = 1;
        }
      }
    });
  program
    .command('workflow')
    .description('发现独立维护的工作流源码')
    .command('list')
    .description('列出全局和项目工作流及其来源')
    .option('--cwd <目录>', '选择项目或关联工作树')
    .action(async (flags: { cwd?: string }) => {
      const entries = await services.listWorkflows(
        directory(flags.cwd),
        flags.cwd !== undefined,
      );
      if (entries.length === 0) console.log('未发现工作流');
      else
        for (const entry of entries)
          console.log(`${entry.reference}\t${entry.path}`);
    });
  const project = program
    .command('project')
    .description('显式初始化或重新关联项目共享安装');
  project
    .command('init')
    .description('初始化或补齐共享安装，保留已有配置和源码')
    .option('--cwd <目录>', '选择仓库或关联工作树')
    .option('--new-identity', '复制目录作为新项目，保留配置并创建新身份')
    .action(async (flags: { cwd?: string; newIdentity?: boolean }) => {
      const path = directory(flags.cwd);
      const result = await services.withProjects((projects) =>
        projects.initialize(path, { newIdentity: flags.newIdentity ?? false }),
      );
      console.log(
        `项目已初始化：${result.projectId}\n共享安装：${result.installationPath}`,
      );
    });
  project
    .command('relink')
    .description('使用已有项目库重新登记，保留身份和本机历史')
    .option('--cwd <目录>', '选择移动或复制后的仓库')
    .option('--move', '原位置仍存在时，明确迁移原项目身份')
    .action(async (flags: { cwd?: string; move?: boolean }) => {
      const path = directory(flags.cwd);
      const result = await services.withProjects((projects) =>
        projects.relink(path, { move: flags.move ?? false }),
      );
      console.log(
        `项目已重新关联：${result.projectId}\n共享安装：${result.installationPath}`,
      );
    });
  const config = program
    .command('config')
    .description('查看和修改配置（复合值使用 JSON）');
  function flags(command: Command, query: boolean): Command {
    command
      .option('--global', '全局显式配置')
      .option('--project', '项目显式配置')
      .option('--cwd <目录>', '选择项目（相对于启动目录）');
    if (query) command.option('--effective', '生效值及来源（默认）');
    return command;
  }
  flags(
    config.command('get <key>').description('查询配置值及各字段来源'),
    true,
  ).action(async (key: string, flags: ConfigFlags) => {
    const layer = queryLayer(flags);
    await configuration(flags, (configuration) =>
      console.log(JSON.stringify(configuration.get(key, layer), null, 2)),
    );
  });
  flags(
    config.command('list').description('列出配置值及各字段来源'),
    true,
  ).action(async (flags: ConfigFlags) => {
    const layer = queryLayer(flags);
    await configuration(flags, (configuration) =>
      console.log(JSON.stringify(configuration.list(layer), null, 2)),
    );
  });
  flags(
    config.command('set <key> <json>').description('保存 JSON 编码的显式值'),
    false,
  ).action(async (key: string, value: string, flags: ConfigFlags) => {
    const layer = mutationLayer(flags);
    const parsed = decode(value);
    await configuration(flags, (configuration) => {
      configuration.set(layer, key, parsed);
      console.log(`已设置${layer === 'global' ? '全局' : '项目'}配置：${key}`);
    });
  });
  flags(
    config.command('unset <key>').description('删除显式配置项及其子项'),
    false,
  ).action(async (key: string, flags: ConfigFlags) => {
    const layer = mutationLayer(flags);
    await configuration(flags, (configuration) => {
      configuration.unset(layer, key);
      console.log(`已删除${layer === 'global' ? '全局' : '项目'}配置：${key}`);
    });
  });
  try {
    if (args.length === 0) {
      program.outputHelp();
      return 0;
    }
    await program.parseAsync([...args], { from: 'user' });
    return exitCode;
  } catch (error: unknown) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? 0 : 2;
    if (
      error instanceof ConfigurationError ||
      error instanceof ProjectError ||
      error instanceof WorkflowError ||
      error instanceof RunUsageError
    ) {
      console.error(error.message);
      return 2;
    }
    console.error('SOFA 操作失败：', error);
    return 1;
  }
}
