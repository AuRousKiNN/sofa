import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { executeCodexTurn } from './codex.js';
import type {
  RoleWriteProtectionOptions,
  RoleWriteProtectionDependencies,
  ProtectedRoleTurn,
  CodexTurnResult,
} from './types.js';
import { RoleWriteProtectionError } from './types.js';

function within(path: string, root: string) {
  return (
    path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
  );
}
function absolute(path: string) {
  if (!isAbsolute(path) || path.includes('\0'))
    throw new TypeError('角色绑定路径必须绝对');
  return resolve(path);
}
async function binding(path: string): Promise<string> {
  const value = absolute(path);
  try {
    await lstat(value);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
    const parent = dirname(value);
    if (parent === value) throw error;
    return join(await binding(parent), relative(parent, value));
  }
  return realpath(value);
}

/** 一个调用共享调用前快照；每个 turn 和调用最终退出都核查，越界后不可恢复执行。 */
export async function withRoleWriteProtection<T>(
  options: RoleWriteProtectionOptions,
  dependencies: RoleWriteProtectionDependencies,
  execute: (turn: ProtectedRoleTurn) => Promise<T>,
): Promise<T> {
  const workspacePath = await realpath(absolute(options.workspacePath));
  const main = await realpath(absolute(options.mainWorkspacePath));
  const run = await binding(options.runDirectory);
  const reports = await binding(options.reportDirectory);
  const handoff = await binding(options.handoffDirectory);
  if (
    !within(reports, run) ||
    reports === run ||
    !within(handoff, run) ||
    handoff === run
  )
    throw new TypeError('报告与交接必须绑定到本次运行内的独立目录');
  const installations = [
    join(main, '.sofa'),
    join(workspacePath, '.sofa'),
    ...(await Promise.all((options.protectedPaths ?? []).map(binding))),
  ];
  for (const path of [reports, handoff])
    if (installations.some((item) => within(path, item) || within(item, path)))
      throw new TypeError('报告与交接不能覆盖共享安装或额外保护路径');
  const scoped = ['planner', 'decomposer', 'documenter'].includes(options.role);
  const scope = options.writeScope
    ? { ...options.writeScope, path: await binding(options.writeScope.path) }
    : undefined;
  if (scoped !== Boolean(scope))
    throw new TypeError(
      '仅 planner/decomposer/documenter 必须具有宿主绑定的写入目标',
    );
  if (scope) {
    if (options.role === 'planner' && scope.kind !== 'file')
      throw new TypeError('planner 必须绑定单个规格文件');
    if (options.role !== 'planner' && scope.kind !== 'directory')
      throw new TypeError('decomposer/documenter 必须绑定输出目录');
    if (options.role === 'documenter') {
      if (!within(scope.path, reports))
        throw new TypeError('documenter 草稿必须属于本次调用报告目录');
    } else if (
      !within(scope.path, workspacePath) ||
      scope.path === workspacePath ||
      within(scope.path, run)
    ) {
      throw new TypeError('定义目标必须属于执行工作树的业务路径');
    }
    if (
      installations.some(
        (item) => within(scope.path, item) || within(item, scope.path),
      )
    )
      throw new TypeError('角色绑定不能覆盖共享安装或保护路径');
  }
  const readonly = [
    ...(options.readonlyPaths ?? []).map(absolute),
    ...(await Promise.all((options.readonlyPaths ?? []).map(binding))),
    ...(options.role === 'decomposer' && scope
      ? [join(scope.path, 'index.json')]
      : []),
  ];
  const protection = await dependencies.workspaces.protect({
    workspacePath,
    writes:
      options.role === 'scout' || options.role === 'reviewer'
        ? []
        : options.writes,
    protectedFiles: options.protectedFiles,
    readonlyPatterns: [
      'specs/README.md',
      'specs/*/README.md',
      'specs/*/executions/',
      'specs/*/spec.tickets/index.json',
    ],
    protectedPaths: [...installations, run],
    readonlyPaths: readonly,
    writablePaths: [reports, handoff],
    ...(scope ? { writeScope: scope } : {}),
  });
  const turns: CodexTurnResult[] = [];
  const protectionErrors: unknown[] = [],
    cleanupErrors: unknown[] = [];
  const pending = new Set<Promise<CodexTurnResult>>();
  const completions: Promise<void>[] = [];
  let active = true,
    originalError: unknown,
    hasOriginalError = false;
  let output: T | undefined;
  async function check() {
    try {
      await protection.check();
    } catch (error) {
      protectionErrors.push(error);
      throw error;
    }
  }
  function failure() {
    return new RoleWriteProtectionError(
      originalError,
      [...turns],
      [...protectionErrors],
      [...cleanupErrors],
    );
  }
  function turn(
    input: Parameters<ProtectedRoleTurn>[0],
  ): Promise<CodexTurnResult> {
    if (!active || pending.size || protectionErrors.length)
      return Promise.reject(
        new Error('角色调用已关闭、正在执行 turn 或曾发生权限失败'),
      );
    if (relative(workspacePath, absolute(input.cwd)) !== '')
      return Promise.reject(new TypeError('turn 必须使用保护快照所属的工作树'));
    const operation = (async () => {
      let result: CodexTurnResult | undefined,
        failed = false,
        error: unknown;
      try {
        result = await executeCodexTurn(input, {
          processes: dependencies.processes,
        });
        turns.push(result);
        dependencies.onTurnResult?.(result);
      } catch (cause) {
        failed = true;
        error = cause;
      }
      try {
        await check();
      } catch {
        if (failed) {
          originalError = error;
          hasOriginalError = true;
        }
        throw failure();
      }
      if (failed) throw error;
      if (!result) throw new Error('turn 未返回结果');
      return result;
    })();
    pending.add(operation);
    // 守卫拥有任务收尾和拒绝处理，即使调用方漏 await 也先等待再销毁备份。
    completions.push(
      operation.then(
        () => {
          pending.delete(operation);
        },
        () => {
          pending.delete(operation);
        },
      ),
    );
    return operation;
  }
  try {
    output = await execute(turn);
  } catch (error) {
    if (error instanceof RoleWriteProtectionError && protectionErrors.length) {
      if (!hasOriginalError) originalError = error.originalError;
    } else {
      originalError = error;
      hasOriginalError = true;
    }
  } finally {
    active = false;
    if (pending.size) {
      if (!hasOriginalError) {
        originalError = new Error('角色调用未等待所属 turn');
        hasOriginalError = true;
      }
      await Promise.all(completions);
    }
    try {
      await check();
    } catch {
      /* check 已保留独立权限错误。 */
    }
    try {
      await protection.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (protectionErrors.length || cleanupErrors.length) throw failure();
  if (hasOriginalError) throw originalError;
  // execute 成功且所有必要核查完成时，output 是该回调的实际返回值（包括合法 undefined）。
  return output as T;
}
