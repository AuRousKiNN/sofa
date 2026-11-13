import { realpathSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { backgroundMainFile } from '../assets/index.js';
import { requestRetro, retroView } from '../retro/index.js';
import { Command, CommanderError, InvalidArgumentError } from 'commander';
import { executeWorkflow, resumeWorkflow } from '../execution/index.js';
import {
  openHistoryReader,
  errorDetails,
  HistoryQueryError,
  validateLogRange,
} from '../history/index.js';
import type { HistoryReader } from '../history/index.js';
import { serveHistory } from '../web/index.js';
import { createWorktree } from '../worktree/index.js';
import { InputError, setupConfiguration } from '../settings/index.js';
function number(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new InvalidArgumentError('需要非负整数');
  return Number(value);
}
export async function runCli(args: string[]): Promise<number> {
  const dataRoot = join(homedir(), '.sofa');
  const retroWorker = backgroundMainFile();
  const program = new Command()
    .name('sofa')
    .description(
      '在已有 checkout 执行内置工作流；支持 setup、worktree、plan、decompose、plan-decompose、build、scout、resume、retro、web 与全局查询',
    )
    .exitOverride();
  let exitCode = 0;
  const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  function query<T>(action: (history: HistoryReader | null) => T): T {
    const path = join(dataRoot, 'sofa.db');
    if (!existsSync(path)) return action(null);
    const history = openHistoryReader(path);
    try {
      return action(history);
    } finally {
      history.close();
    }
  }
  async function launch(
    workflow: Parameters<typeof executeWorkflow>[0]['workflow'] | 'resume',
    options: { cwd: string; issue?: string; reviewBase?: string },
    request?: string,
  ) {
    const controller = new AbortController();
    let interrupted: 'SIGINT' | 'SIGTERM' | undefined;
    const interrupt = (signal: 'SIGINT' | 'SIGTERM') => {
      interrupted ??= signal;
      controller.abort(new Error(`收到 ${signal}`));
    };
    const sigint = () => interrupt('SIGINT'),
      sigterm = () => interrupt('SIGTERM');
    process.on('SIGINT', sigint);
    process.on('SIGTERM', sigterm);
    try {
      const common = {
        dataRoot,
        signal: controller.signal,
        progress: (message: string) => console.error(message),
      };
      const result =
        workflow === 'resume'
          ? await resumeWorkflow({ ...common, runId: request ?? '' })
          : await executeWorkflow({
              directory: options.cwd,
              workflow,
              ...(request === undefined ? {} : { request }),
              ...(options.issue === undefined ? {} : { issue: options.issue }),
              ...(options.reviewBase === undefined
                ? {}
                : { reviewBase: options.reviewBase }),
              ...common,
            });
      // execution 返回 completed 时，build 的全部资源与成功收尾记录已处理完毕。
      // 复用手动补跑的认领；只等待独立进程创建，不等待后台就绪或报告。
      if (
        !interrupted &&
        result.workflow === 'build' &&
        result.status === 'completed' &&
        ['passed', 'failed'].includes(result.acceptance)
      ) {
        try {
          await requestRetro({
            dataRoot,
            runId: result.runId,
            worker: retroWorker,
          });
        } catch (cause) {
          console.error(
            `自动复盘交接失败，可用 sofa retro ${result.runId} 补跑：${errorDetails(cause)}`,
          );
        }
      }
      print(result);
      exitCode =
        interrupted === 'SIGINT'
          ? 130
          : interrupted === 'SIGTERM'
            ? 143
            : result.status === 'completed' && result.acceptance !== 'failed'
              ? 0
              : 1;
    } finally {
      process.off('SIGINT', sigint);
      process.off('SIGTERM', sigterm);
    }
  }
  program
    .command('setup')
    .description('创建包含全部配置项的 sofa.json，保留已有文件')
    .option('--cwd <path>', 'checkout 目录', '.')
    .action((options: { cwd: string }) => {
      print(setupConfiguration(options.cwd));
      console.error(
        '请根据仓库实际确认 quality 命令后写入 sofa.json；模板检查会失败。',
      );
    });
  program
    .command('worktree')
    .description('显式创建带有项目配置的 Git 工作树')
    .command('create')
    .argument('<branch>', '交给项目命令的分支名')
    .description('调用项目命令创建工作树并核对结果，不启动工作流')
    .option('--cwd <path>', '来源工作区目录', '.')
    .option(
      '--path <path>',
      '目标目录，默认在主工作树同级的 <project>-worktrees/<branch>',
    )
    .action(async (branch: string, options: { cwd: string; path?: string }) => {
      const controller = new AbortController();
      let interrupted: 'SIGINT' | 'SIGTERM' | undefined;
      const interrupt = (signal: 'SIGINT' | 'SIGTERM') => {
        interrupted ??= signal;
        controller.abort(new Error(`收到 ${signal}`));
      };
      const sigint = () => interrupt('SIGINT'),
        sigterm = () => interrupt('SIGTERM');
      process.on('SIGINT', sigint);
      process.on('SIGTERM', sigterm);
      try {
        print(
          await createWorktree({
            directory: options.cwd,
            branch,
            signal: controller.signal,
            ...(options.path === undefined ? {} : { path: options.path }),
          }),
        );
      } catch (cause) {
        if (!interrupted) throw cause;
        console.error(errorDetails(cause));
      } finally {
        process.off('SIGINT', sigint);
        process.off('SIGTERM', sigterm);
        if (interrupted) exitCode = interrupted === 'SIGINT' ? 130 : 143;
      }
    });
  for (const workflow of [
    'scout',
    'plan',
    'decompose',
    'plan-decompose',
  ] as const) {
    const command = program
      .command(workflow)
      .argument('<request>', '调查问题、需求或变更说明')
      .description(
        workflow === 'scout'
          ? '只读调查并返回发现与依据'
          : workflow === 'plan'
            ? '根据指令生成并发布 GitHub 规格 issue'
            : workflow === 'decompose'
              ? '拆分并发布 GitHub 任务 issues 与关系'
              : '先发布规格 issue，再以该 issue 为输入拆分并发布任务',
      )
      .option('--cwd <path>', 'checkout 目录', '.');
    command.action((request: string, options: { cwd: string }) =>
      launch(workflow, options, request),
    );
  }
  program
    .command('build')
    .argument('[request]', '实施指令或附加约束')
    .description('按规格实现、检查、审查和有限修复，完成实现本地提交')
    .option('--cwd <path>', 'checkout 目录', '.')
    .option(
      '--issue <reference>',
      '需求引用，Issue URL 或相对 checkout 的文件路径',
    )
    .option('--review-base <commit>', '审查基准提交 SHA，默认取启动时的 HEAD')
    .action(
      (
        request: string | undefined,
        options: { cwd: string; issue?: string; reviewBase?: string },
      ) => launch('build', options, request),
    );
  program
    .command('resume')
    .argument('<run-id>', '未完成运行的 ID')
    .description('在原 checkout 使用当前配置恢复；复用已完成阶段并追加尝试')
    .action((id: string) => launch('resume', { cwd: '.' }, id));
  program
    .command('retro')
    .argument('<run-id>', '原 build 运行 ID')
    .description('请求一次独立的只读后台复盘；重复请求复用认领或报告')
    .action(async (runId: string) => {
      print(
        await requestRetro({
          dataRoot,
          runId,
          worker: retroWorker,
        }),
      );
    });
  program
    .command('web')
    .description('启动本机只读 HTTP 运行查询；远程访问使用 SSH 隧道')
    .option(
      '--port <number>',
      '监听端口（0 自动分配，最大 65535；仅监听 127.0.0.1）',
      number,
      4317,
    )
    .action(async (options: { port: number }) => {
      if (options.port > 65535) throw new InputError('--port 必须为 0–65535');
      const controller = new AbortController();
      let interrupted: 'SIGINT' | 'SIGTERM' | undefined;
      const stop = (signal: 'SIGINT' | 'SIGTERM') => {
        interrupted ??= signal;
        controller.abort();
      };
      const sigint = () => stop('SIGINT'),
        sigterm = () => stop('SIGTERM');
      process.on('SIGINT', sigint);
      process.on('SIGTERM', sigterm);
      try {
        await serveHistory({
          databasePath: join(dataRoot, 'sofa.db'),
          port: options.port,
          signal: controller.signal,
          ready: (url) => {
            const link =
              process.stdout.isTTY && process.env.TERM !== 'dumb'
                ? `\u001b]8;;${url}\u001b\\${url}\u001b]8;;\u001b\\`
                : url;
            console.log(`SOFA Web runs on: ${link}`);
          },
        });
        exitCode =
          interrupted === 'SIGINT' ? 130 : interrupted === 'SIGTERM' ? 143 : 0;
      } finally {
        process.off('SIGINT', sigint);
        process.off('SIGTERM', sigterm);
      }
    });
  program
    .command('runs')
    .description('查询全局历史，或按 checkout 绝对路径筛选')
    .option('--cwd <path>', 'checkout 路径（移动前的历史也可按原路径查询）')
    .action((options: { cwd?: string }) => {
      let checkout: string | undefined;
      if (options.cwd !== undefined) {
        checkout = resolve(options.cwd);
        try {
          checkout = realpathSync(checkout);
        } catch (cause) {
          if (!(
            cause instanceof Error &&
            'code' in cause &&
            cause.code === 'ENOENT'
          ))
            throw cause;
        }
      }
      print(query((history) => history?.list(checkout) ?? []));
    });
  program
    .command('show')
    .argument('<run-id>')
    .description('查询 build 结果、复盘状态、阶段尝试与配置快照（JSON）')
    .option('--retro', '读取原运行的复盘')
    .option('--json', '返回完整 JSON（默认输出格式）')
    .action((id: string, options: { retro?: boolean }) => {
      query((history) => {
        const result = history?.detail(id);
        if (!history || !result) throw new InputError(`运行不存在：${id}`);
        const retro = retroView(history.background(id, 'retro'));
        print(options.retro ? retro : { ...result, retro });
      });
    });
  program
    .command('logs')
    .argument('<run-id>')
    .description('列出日志引用；指定命令 ID 后读取有界字节范围')
    .option('--command <id>', 'show 中的命令 ID')
    .option('--stream <name>', 'stdout 或 stderr', 'stdout')
    .option('--offset <bytes>', '起始字节', number, 0)
    .option('--limit <bytes>', '最多读取字节（上限 1048576）', number, 65536)
    .action(
      (
        id: string,
        options: {
          command?: string;
          stream: string;
          offset: number;
          limit: number;
        },
      ) => {
        validateLogRange(options);
        query((history) => {
          if (!history) throw new InputError(`运行不存在：${id}`);
          if (!options.command) print(history.logCommands(id));
          else
            process.stdout.write(
              history.readLog(id, { ...options, command: options.command }),
            );
        });
      },
    );
  try {
    await program.parseAsync(args, { from: 'user' });
  } catch (cause) {
    if (cause instanceof CommanderError) return cause.exitCode === 0 ? 0 : 2;
    console.error(errorDetails(cause));
    return cause instanceof InputError || cause instanceof HistoryQueryError
      ? 2
      : 1;
  }
  return exitCode;
}
