import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { TestContext } from 'node:test';

export const root = resolve(import.meta.dirname, '../..');
export interface CommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}
export class Environment {
  readonly state: string;
  readonly home: string;
  readonly repo: string;
  readonly env: NodeJS.ProcessEnv;
  readonly commands: {
    file: string;
    args: readonly string[];
    result?: CommandResult;
  }[] = [];
  private readonly children = new Set<ReturnType<Environment['start']>>();
  private readonly finalizers: (() => Promise<void> | void)[] = [];
  constructor(readonly directory: string) {
    this.state = join(directory, 'state');
    this.home = join(this.state, 'home');
    this.repo = join(this.state, 'repo');
    this.env = {
      HOME: this.home,
      TMPDIR: join(this.state, 'tmp'),
      PATH: join(this.state, 'bin') + delimiter + process.env.PATH,
      LANG: 'en_US.UTF-8',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(this.home, '.gitconfig'),
      GIT_TERMINAL_PROMPT: '0',
      SOFA_TEST_SCRIPT: join(this.state, 'codex.json'),
    };
  }
  static async create() {
    const environment = new Environment(
      await realpath(await mkdtemp(join(tmpdir(), 'sofa-test-'))),
    );
    for (const path of [
      environment.home,
      environment.repo,
      environment.env.TMPDIR,
      join(environment.state, 'bin'),
    ])
      if (path) await mkdir(path, { recursive: true });
    return environment;
  }
  own(action: () => Promise<void> | void) {
    this.finalizers.push(action);
  }
  start(file: string, args: readonly string[], cwd = this.repo) {
    const record: Environment['commands'][number] = { file, args };
    this.commands.push(record);
    const child = spawn(file, args, {
      cwd,
      env: this.env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '',
      stderr = '';
    const observers = new Set<() => void>();
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      for (const observe of observers) observe();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    let closed = false;
    const done = new Promise<CommandResult>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => {
        closed = true;
        const result = { code, signal, stdout, stderr };
        record.result = result;
        resolve(result);
        for (const observe of observers) observe();
      });
    });
    // 注册即时拒绝处理；调用者仍从 done 取得原错误。
    done.catch(() => {});
    const signal = (value: NodeJS.Signals) => {
      if (!closed) child.kill(value);
    };
    const handle = {
      child,
      done,
      signal,
      ready: (pattern: RegExp) =>
        new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => finish(new Error(`等待握手超时：${stdout} ${stderr}`)),
            10_000,
          );
          const observe = () => {
            if (pattern.test(stdout)) finish();
            else if (closed)
              finish(new Error(`握手前退出：${stdout} ${stderr}`));
          };
          const finish = (error?: Error) => {
            clearTimeout(timer);
            observers.delete(observe);
            if (error) reject(error);
            else resolve();
          };
          observers.add(observe);
          observe();
        }),
      stop: async () => {
        if (!closed && child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch (error) {
            if (!(
              error instanceof Error &&
              'code' in error &&
              error.code === 'ESRCH'
            ))
              throw error;
          }
        }
        await bounded(done, 10_000);
      },
    };
    this.children.add(handle);
    return handle;
  }
  async command(file: string, args: readonly string[], cwd = this.repo) {
    const child = this.start(file, args, cwd);
    try {
      return await bounded(child.done, 30_000);
    } finally {
      await child.stop();
      this.children.delete(child);
    }
  }
  async cli(args: readonly string[], expected = 0, cwd = this.repo) {
    const result = await this.command(
      process.execPath,
      [join(root, 'dist/main.js'), ...args],
      cwd,
    );
    assert.equal(
      result.code,
      expected,
      JSON.stringify(
        {
          args,
          ...result,
          stdout: result.stdout.slice(-2000),
          stderr: result.stderr.slice(0, 2000),
        },
        null,
        2,
      ),
    );
    return result;
  }
  async git(...args: string[]) {
    const result = await this.command('git', args);
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  }
  async initialize() {
    await this.git('init', '-b', 'main');
    await this.git('config', 'user.name', 'SOFA test');
    await this.git('config', 'user.email', 'test@example.invalid');
    await writeFile(join(this.repo, 'README.md'), '# 测试项目\n');
    await this.git('add', '.');
    await this.git('commit', '-m', '初始项目');
    await this.cli(['project', 'init']);
    await cp(join(root, 'workflows'), join(this.home, '.sofa/workflow'), {
      recursive: true,
    });
    const checks = Object.fromEntries(
      ['test', 'lint', 'typecheck', 'build'].map((name) => [
        name,
        {
          argv: [process.execPath, '-e', `console.log("checked ${name}")`],
          area: 'backend',
          operation: name === 'test' ? 'build' : name,
          timeout_seconds: 10,
        },
      ]),
    );
    await this.cli([
      'config',
      'set',
      'quality',
      JSON.stringify({ checks, not_applicable: {} }),
      '--project',
    ]);
    for (const role of ['scout', 'planner', 'decomposer'])
      await this.cli([
        'config',
        'set',
        `agents.${role}.subagents.enabled`,
        'false',
        '--project',
      ]);
    await writeFile(
      join(this.state, 'bin/codex'),
      `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' --import '${join(root, 'node_modules/tsx/dist/loader.mjs')}' '${join(root, 'tests/support/codex.ts')}' "$@"\n`,
      { mode: 0o700 },
    );
  }
  async settle() {
    const errors: unknown[] = [];
    for (const action of this.finalizers.splice(0).reverse()) {
      try {
        await action();
      } catch (error) {
        errors.push(error);
      }
    }
    for (const child of this.children) {
      try {
        await child.stop();
      } catch (error) {
        errors.push(error);
      }
    }
    this.children.clear();
    if (errors.length) throw new AggregateError(errors, '测试环境资源收尾失败');
  }
  async baseline() {
    await this.settle();
    await cp(this.state, join(this.directory, 'baseline'), {
      recursive: true,
      filter: (path) => !path.endsWith('/locks'),
    });
  }
  async restore() {
    await this.settle();
    await access(join(this.directory, 'baseline'));
    // 保留现有锁文件 inode；其余资料整体恢复，包含成对数据库及 WAL。
    const locks = join(this.home, '.sofa/locks');
    const retained = join(this.directory, 'locks');
    await mkdir(retained, { recursive: true });
    const { rename } = await import('node:fs/promises');
    try {
      for (const name of await readdir(locks))
        await rename(join(locks, name), join(retained, name));
    } catch (error) {
      if (!(
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT'
      ))
        throw error;
    }
    await rm(this.state, { recursive: true, force: true });
    await cp(join(this.directory, 'baseline'), this.state, { recursive: true });
    await mkdir(locks, { recursive: true });
    for (const name of await readdir(retained))
      await rename(join(retained, name), join(locks, name));
    this.commands.length = 0;
  }
  async preserve(name: string, error: unknown) {
    const path = join(
      this.directory,
      'failures',
      `${Date.now()}-${name.replaceAll(/[^\p{L}\p{N}_-]/gu, '_')}`,
    );
    await mkdir(path, { recursive: true });
    await cp(this.state, join(path, 'state'), { recursive: true });
    await writeFile(
      join(path, 'failure.json'),
      JSON.stringify(
        {
          name,
          error: error instanceof Error ? error.stack : String(error),
          commands: this.commands,
        },
        null,
        2,
      ),
    );
    console.error(`失败现场：${path}`);
  }
}
export async function bounded<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`等待超过 ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export function scenarios(
  setup: (environment: Environment) => Promise<void> = async () => {},
) {
  let environment: Environment;
  let blocked: unknown;
  let failed = false;
  before(async () => {
    environment = await Environment.create();
    try {
      await setup(environment);
      await environment.baseline();
    } catch (error) {
      failed = true;
      await environment.preserve('初始化', error);
      throw error;
    }
  });
  after(async () => {
    try {
      await environment?.settle();
    } catch (error) {
      failed = true;
      await environment.preserve('最终收尾', error);
      throw error;
    } finally {
      if (environment && !failed)
        await rm(environment.directory, { recursive: true, force: true });
    }
  });
  return (
    name: string,
    action: (environment: Environment, context: TestContext) => Promise<void>,
  ) => {
    test(name, async (context) => {
      if (blocked) {
        context.skip(
          `未执行：环境恢复或收尾失败：${blocked instanceof Error ? blocked.message : '未知环境错误'}`,
        );
        return;
      }
      try {
        await environment.restore();
      } catch (error) {
        blocked = error;
        failed = true;
        await environment.preserve(name, error);
        throw error;
      }
      const errors: unknown[] = [];
      try {
        await action(environment, context);
      } catch (error) {
        errors.push(error);
      }
      try {
        await environment.settle();
      } catch (error) {
        blocked = error;
        errors.push(error);
      }
      if (errors.length) {
        failed = true;
        const failure =
          errors.length === 1
            ? errors[0]
            : new AggregateError(errors, '场景及资源收尾失败');
        try {
          await environment.preserve(name, failure);
        } catch (error) {
          blocked = error;
          throw new AggregateError([...errors, error], '场景与现场保存失败', {
            cause: error,
          });
        }
        throw failure;
      }
    }).catch(() => {});
  };
}
