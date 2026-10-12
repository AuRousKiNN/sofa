import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openDatabase } from '../src/modules/storage/index.js';
import { createProcessScope } from '../src/modules/processes/index.js';
import {
  createWorkspaces,
  WorkspacePermissionError,
} from '../src/modules/workspaces/index.js';
import {
  withRoleWriteProtection,
  RoleWriteProtectionError,
} from '../src/modules/agents/index.js';
import type {
  CodexTurnOptions,
  RoleWriteProtectionOptions,
} from '../src/modules/agents/index.js';
import { protocolProcessSource } from './fixtures/agents-protocol.js';

function git(cwd: string, ...args: string[]) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trimEnd();
}
function environment(t: TestContext) {
  const directory = realpathSync(
    mkdtempSync(join(tmpdir(), 'sofa-protection-')),
  );
  const workspace = join(directory, '业务 with spaces');
  mkdirSync(workspace);
  git(workspace, 'init', '-b', 'main');
  git(workspace, 'config', 'user.name', 'SOFA 测试');
  git(workspace, 'config', 'user.email', 'test@sofa.invalid');
  git(workspace, 'config', 'commit.gpgsign', 'false');
  git(workspace, 'config', 'core.hooksPath', '/dev/null');
  for (const name of [
    'src',
    'specs/demo/spec.tickets',
    '.sofa',
    '.codex/agents',
    'ignored',
    'shape',
  ])
    mkdirSync(join(workspace, name), { recursive: true });
  writeFileSync(join(workspace, '.gitignore'), '.sofa/\nignored/\n');
  writeFileSync(join(workspace, 'src/code.ts'), '已提交代码');
  writeFileSync(join(workspace, 'src/tool'), '原始脚本', { mode: 0o755 });
  writeFileSync(join(workspace, 'shape/file'), '原始形态');
  writeFileSync(join(workspace, 'specs/demo/spec.md'), '固定规格');
  writeFileSync(join(workspace, 'specs/demo/README.md'), '宿主概览');
  writeFileSync(join(workspace, '.sofa/project.db'), '安装资料');
  writeFileSync(join(workspace, '.codex/agents/research.toml'), '调查配置');
  writeFileSync(join(workspace, 'ignored/input.txt'), '被忽略的绑定输入');
  symlinkSync('code.ts', join(workspace, 'src/link'));
  symlinkSync('file', join(workspace, 'shape/link'));
  writeFileSync(join(workspace, 'shape/tool'), '形态测试脚本', { mode: 0o755 });
  git(workspace, 'add', '.');
  git(workspace, 'commit', '-m', '建立保护验收仓库');
  // 已有暂存与未暂存状态必须原样保留。
  writeFileSync(join(workspace, 'src/code.ts'), '用户已暂存代码');
  git(workspace, 'add', 'src/code.ts');
  writeFileSync(join(workspace, 'src/code.ts'), '用户未暂存代码');
  writeFileSync(join(workspace, 'untracked.txt'), '原有未跟踪文件');
  const run = join(directory, '本机运行');
  const reports = join(run, 'invocations/current/reports');
  const handoff = join(run, 'handoff');
  mkdirSync(reports, { recursive: true });
  mkdirSync(handoff);
  writeFileSync(join(run, 'input.json'), '宿主输入');
  const database = openDatabase({
    scope: 'global',
    path: join(directory, 'global.db'),
  });
  const processes = createProcessScope({
    database,
    runId: '保护运行',
    graceMs: 20,
  });
  const workspaces = createWorkspaces({ processes });
  t.after(async () => {
    const closure = await processes.close({ force: true });
    database.close();
    rmSync(directory, { recursive: true, force: true });
    assert.equal(closure.childrenExited, true);
  });
  const binding: RoleWriteProtectionOptions = {
    role: 'builder',
    workspacePath: workspace,
    mainWorkspacePath: workspace,
    runDirectory: run,
    reportDirectory: reports,
    handoffDirectory: handoff,
    writes: null,
    protectedFiles: ['.sofa/', '.codex/agents/'],
    readonlyPaths: [
      join(workspace, 'specs/demo/spec.md'),
      join(workspace, 'ignored/input.txt'),
    ],
  };
  function turnOptions(scenario = 'success', mutate = ''): CodexTurnOptions {
    const executablePath = join(directory, `codex-${scenario}.mjs`);
    writeFileSync(
      executablePath,
      `#!${process.execPath}\nimport { writeFileSync } from 'node:fs';\nconst scenario = ${JSON.stringify(scenario)};\n${protocolProcessSource.replace("notify('fixture/ready', scope);", `${mutate}\nnotify('fixture/ready', scope);`)}`,
      { mode: 0o755 },
    );
    return {
      executablePath,
      cwd: workspace,
      model: 'test-model',
      effort: 'high',
      developerInstructions: '保护验收角色',
      prompt: '执行可控 turn',
      fastMode: false,
      sandbox: {
        type: 'workspaceWrite',
        writableRoots: [workspace, run],
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      },
      startupTimeoutMs: 2000,
      turnTimeoutMs: 2000,
      shutdownGraceMs: 30,
    };
  }
  return {
    directory,
    workspace,
    run,
    reports,
    handoff,
    workspaces,
    processes,
    binding,
    turnOptions,
    call: <T>(
      options: RoleWriteProtectionOptions,
      callback: Parameters<typeof withRoleWriteProtection<T>>[2],
    ) => withRoleWriteProtection(options, { workspaces, processes }, callback),
  };
}
async function breach(operation: Promise<unknown>) {
  try {
    await operation;
    assert.fail('应拒绝越界');
  } catch (error) {
    assert.ok(error instanceof RoleWriteProtectionError);
    return error;
  }
}
function restorations(error: RoleWriteProtectionError) {
  return error.protectionErrors.flatMap((item) =>
    item instanceof WorkspacePermissionError ? item.breaches : [],
  );
}

await test('builder 在脏工作树实施业务改动，输入、配置、宿主资料与 index 保持独立保护', async (t) => {
  const env = environment(t);
  const indexPath = join(env.workspace, '.git/index');
  const index = readFileSync(indexPath);
  await env.call(env.binding, async (turn) => {
    const first = await turn(env.turnOptions());
    assert.equal(first.status, 'completed');
    writeFileSync(join(env.workspace, 'src/code.ts'), '合法业务实施');
    writeFileSync(join(env.reports, 'report.md'), '独立报告');
    writeFileSync(join(env.handoff, 'handoff.md'), '交接');
    assert.equal(
      (
        await turn({
          ...env.turnOptions(),
          ...(first.threadId ? { threadId: first.threadId } : {}),
        })
      ).status,
      'completed',
    );
  });
  assert.equal(
    readFileSync(join(env.workspace, 'src/code.ts'), 'utf8'),
    '合法业务实施',
  );
  assert.deepEqual(readFileSync(indexPath), index);
  assert.equal(git(env.workspace, 'show', ':src/code.ts'), '用户已暂存代码');
  const error = await breach(
    env.call(env.binding, () => {
      for (const name of [
        'specs/demo/spec.md',
        'ignored/input.txt',
        '.sofa/project.db',
        '.codex/agents/research.toml',
        'specs/demo/README.md',
      ])
        writeFileSync(join(env.workspace, name), '越界');
      writeFileSync(join(env.run, 'input.json'), '越界宿主资料');
      git(env.workspace, 'add', '-A');
      return Promise.resolve('不应成功');
    }),
  );
  assert.ok(restorations(error).every((item) => item.status === 'restored'));
  assert.equal(
    readFileSync(join(env.workspace, 'specs/demo/spec.md'), 'utf8'),
    '固定规格',
  );
  assert.equal(
    readFileSync(join(env.workspace, 'ignored/input.txt'), 'utf8'),
    '被忽略的绑定输入',
  );
  assert.equal(
    readFileSync(join(env.workspace, '.sofa/project.db'), 'utf8'),
    '安装资料',
  );
  assert.equal(
    readFileSync(join(env.workspace, '.codex/agents/research.toml'), 'utf8'),
    '调查配置',
  );
  assert.equal(
    readFileSync(join(env.workspace, 'specs/demo/README.md'), 'utf8'),
    '宿主概览',
  );
  assert.equal(readFileSync(join(env.run, 'input.json'), 'utf8'), '宿主输入');
  assert.deepEqual(readFileSync(indexPath), index);
});

await test('只读角色的成功、失败、超时与取消 turn 均恢复越界，并阻断输出修正', async (t) => {
  for (const exit of ['success', 'failed', 'timeout', 'cancelled'])
    await t.test(exit, async (t) => {
      const env = environment(t);
      const controller = new AbortController();
      const options = env.turnOptions(
        exit === 'timeout' || exit === 'cancelled' ? 'hang' : exit,
        `writeFileSync(${JSON.stringify(join(env.workspace, 'src/code.ts'))}, 'turn 越界');`,
      );
      let retryReached = false;
      const error = await breach(
        env.call({ ...env.binding, role: 'scout' }, async (turn) => {
          try {
            await turn({
              ...options,
              turnTimeoutMs: exit === 'timeout' ? 80 : 2000,
              signal: controller.signal,
              onEvent(event) {
                if (exit === 'cancelled' && event.method === 'fixture/ready')
                  controller.abort();
              },
            });
          } catch (error) {
            assert.ok(error instanceof RoleWriteProtectionError);
          }
          await assert.rejects(turn(options));
          retryReached = true; // 捕获异常不能使整个调用成功。
          return '忽略权限失败';
        }),
      );
      assert.equal(retryReached, true);
      assert.equal(error.turns.length, 1);
      assert.equal(
        error.turns[0]?.status,
        exit === 'success'
          ? 'completed'
          : exit === 'failed'
            ? 'failed'
            : 'interrupted',
      );
      assert.ok(error.turns[0]?.events.length);
      assert.equal(
        error.turns[0]?.processes.every((item) => item.status === 'exited'),
        true,
      );
      assert.equal(
        readFileSync(join(env.workspace, 'src/code.ts'), 'utf8'),
        '用户未暂存代码',
      );
      assert.ok(
        restorations(error).some(
          (item) => item.path === 'src/code.ts' && item.status === 'restored',
        ),
      );
    });
});

await test('planner、decomposer 与 documenter 只写宿主绑定目标及当前报告，reviewer 保持业务只读', async (t) => {
  const env = environment(t);
  const spec = join(env.workspace, 'specs/new/spec.md');
  await env.call(
    {
      ...env.binding,
      role: 'planner',
      writes: [],
      writeScope: { path: spec, kind: 'file' },
    },
    () => {
      mkdirSync(join(env.workspace, 'specs/new'));
      writeFileSync(spec, '新绑定规格');
      writeFileSync(join(env.reports, 'planning.md'), '规划报告');
      return Promise.resolve();
    },
  );
  const tickets = join(env.workspace, 'specs/new/spec.tickets');
  await env.call(
    {
      ...env.binding,
      role: 'decomposer',
      writeScope: { path: tickets, kind: 'directory' },
      readonlyPaths: [spec],
    },
    () => {
      mkdirSync(join(tickets, 'tickets'), { recursive: true });
      writeFileSync(join(tickets, 'tickets/new_task.md'), '任务');
      return Promise.resolve();
    },
  );
  const error = await breach(
    env.call(
      {
        ...env.binding,
        role: 'decomposer',
        writeScope: { path: tickets, kind: 'directory' },
        readonlyPaths: [spec],
      },
      () => {
        writeFileSync(spec, '篡改来源');
        writeFileSync(join(tickets, 'index.json'), '{}');
        writeFileSync(
          join(env.workspace, 'specs/demo/spec.tickets/other.md'),
          '未绑定集合',
        );
        return Promise.resolve();
      },
    ),
  );
  assert.ok(
    restorations(error).some(
      (item) => item.path.endsWith('index.json') && item.status === 'removed',
    ),
  );
  assert.equal(readFileSync(spec, 'utf8'), '新绑定规格');
  assert.equal(existsSync(join(tickets, 'index.json')), false);
  await env.call(
    {
      ...env.binding,
      role: 'documenter',
      writeScope: { path: env.reports, kind: 'directory' },
    },
    () => {
      writeFileSync(join(env.reports, 'draft.md'), '文档草稿');
      return Promise.resolve();
    },
  );
  await breach(
    env.call({ ...env.binding, role: 'reviewer', writes: ['**'] }, () => {
      writeFileSync(join(env.workspace, 'src/code.ts'), '评审擅自实施');
      writeFileSync(join(env.reports, 'review.md'), '允许的评审报告');
      return Promise.resolve();
    }),
  );
  assert.equal(
    readFileSync(join(env.workspace, 'src/code.ts'), 'utf8'),
    '用户未暂存代码',
  );
  assert.equal(
    readFileSync(join(env.reports, 'review.md'), 'utf8'),
    '允许的评审报告',
  );
});

await test('越界创建、删除、权限与形态变化恢复到调用前，符号链接不穿透到外部', async (t) => {
  const env = environment(t);
  const outside = join(env.directory, 'external');
  mkdirSync(outside);
  writeFileSync(join(outside, 'file'), '外部内容');
  const error = await breach(
    env.call({ ...env.binding, role: 'reviewer' }, () => {
      unlinkSync(join(env.workspace, 'untracked.txt'));
      chmodSync(join(env.workspace, 'src/tool'), 0o644);
      chmodSync(join(env.workspace, 'shape/tool'), 0o644);
      unlinkSync(join(env.workspace, 'shape/link'));
      writeFileSync(join(env.workspace, 'shape/link'), '链接变为普通文件');
      unlinkSync(join(env.workspace, 'src/link'));
      writeFileSync(join(env.workspace, 'src/link'), '链接变文件');
      unlinkSync(join(env.workspace, 'shape/file'));
      mkdirSync(join(env.workspace, 'shape/file'));
      writeFileSync(join(env.workspace, 'shape/file/child'), '文件变目录');
      rmSync(join(env.workspace, 'src'), { recursive: true });
      symlinkSync(outside, join(env.workspace, 'src'));
      writeFileSync(join(env.workspace, 'created.txt'), '新增越界文件');
      return Promise.resolve();
    }),
  );
  assert.ok(
    restorations(error).every(
      (item) => item.status === 'restored' || item.status === 'removed',
    ),
    error.message,
  );
  assert.equal(readFileSync(join(outside, 'file'), 'utf8'), '外部内容');
  assert.equal(lstatSync(join(env.workspace, 'src')).isDirectory(), true);
  assert.equal(
    readFileSync(join(env.workspace, 'src/code.ts'), 'utf8'),
    '用户未暂存代码',
  );
  assert.equal(lstatSync(join(env.workspace, 'src/tool')).mode & 0o777, 0o755);
  assert.equal(readlinkSync(join(env.workspace, 'src/link')), 'code.ts');
  assert.equal(readlinkSync(join(env.workspace, 'shape/link')), 'file');
  assert.equal(
    lstatSync(join(env.workspace, 'shape/tool')).mode & 0o777,
    0o755,
  );
  assert.equal(
    readFileSync(join(env.workspace, 'shape/file'), 'utf8'),
    '原始形态',
  );
  assert.equal(
    readFileSync(join(env.workspace, 'untracked.txt'), 'utf8'),
    '原有未跟踪文件',
  );
  assert.equal(existsSync(join(env.workspace, 'created.txt')), false);
});

await test('builder 白名单中 * 不跨目录，最终宿主异常也核查，损坏的 index 可恢复', async (t) => {
  const env = environment(t);
  mkdirSync(join(env.workspace, 'src/nested'));
  writeFileSync(join(env.workspace, 'src/nested/code.ts'), '嵌套原文');
  const indexPath = join(env.workspace, '.git/index');
  const index = readFileSync(indexPath);
  const originalError = new Error('gate 的原始失败');
  const error = await breach(
    env.call({ ...env.binding, writes: ['src/*.ts'] }, () => {
      writeFileSync(join(env.workspace, 'src/code.ts'), '允许的源文件');
      writeFileSync(join(env.workspace, 'src/nested/code.ts'), '越过目录层级');
      writeFileSync(indexPath, 'broken index');
      return Promise.reject(originalError);
    }),
  );
  assert.equal(error.originalError, originalError);
  assert.equal(
    readFileSync(join(env.workspace, 'src/code.ts'), 'utf8'),
    '允许的源文件',
  );
  assert.equal(
    readFileSync(join(env.workspace, 'src/nested/code.ts'), 'utf8'),
    '嵌套原文',
  );
  assert.deepEqual(readFileSync(indexPath), index);
  await assert.rejects(
    env.call({ ...env.binding, reportDirectory: env.workspace }, () =>
      Promise.resolve('未执行'),
    ),
    /独立目录/,
  );
  const alias = join(env.run, 'report-alias');
  symlinkSync(join(env.workspace, 'src'), alias);
  await assert.rejects(
    env.call({ ...env.binding, reportDirectory: alias }, () =>
      Promise.resolve('未执行'),
    ),
    /独立目录/,
  );
});

await test('关联工作树使用自己的 index，同时保护主工作区共享安装与本机历史', async (t) => {
  const env = environment(t);
  const linked = join(env.directory, '关联工作树');
  git(env.workspace, 'worktree', 'add', '-b', 'linked', linked);
  const indexPath = git(
    linked,
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'index',
  );
  const index = readFileSync(indexPath);
  const history = join(env.run, 'invocations/previous/report.md');
  mkdirSync(join(env.run, 'invocations/previous'));
  writeFileSync(history, '已有调用历史');
  const error = await breach(
    env.call(
      {
        ...env.binding,
        workspacePath: linked,
        readonlyPaths: [join(linked, 'specs/demo/spec.md')],
      },
      () => {
        writeFileSync(join(linked, 'src/code.ts'), '关联树合法实施');
        writeFileSync(join(env.workspace, '.sofa/project.db'), '篡改共享安装');
        writeFileSync(history, '篡改历史');
        git(linked, 'add', 'src/code.ts');
        return Promise.resolve();
      },
    ),
  );
  assert.ok(restorations(error).some((item) => item.path === '@git-index'));
  assert.deepEqual(readFileSync(indexPath), index);
  assert.equal(
    readFileSync(join(linked, 'src/code.ts'), 'utf8'),
    '关联树合法实施',
  );
  assert.equal(
    readFileSync(join(env.workspace, 'src/code.ts'), 'utf8'),
    '用户未暂存代码',
  );
  assert.equal(
    readFileSync(join(env.workspace, '.sofa/project.db'), 'utf8'),
    '安装资料',
  );
  assert.equal(readFileSync(history, 'utf8'), '已有调用历史');
});
