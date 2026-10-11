import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import type {
  WorkflowInput,
  WorkflowOptionRegistrar,
  WorkspaceAccess,
} from '../../workflow-contract.js';
import { optionRegistrar, parseInput, publicCommand } from './options.js';
import { WorkflowError } from './types.js';
import type {
  LoadedWorkflow,
  WorkflowDescriptor,
  WorkflowDirectories,
  Workflows,
  WorkflowSource,
} from './types.js';

const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
function absent(cause: unknown): boolean {
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';
}
export function createWorkflows(directories: WorkflowDirectories): Workflows {
  const locations = Object.freeze({ ...directories });
  for (const directory of [
    locations.globalDirectory,
    locations.projectDirectory,
  ])
    if (
      directory !== undefined &&
      (!isAbsolute(directory) || directory.includes('\0'))
    )
      throw new WorkflowError(
        'discovery',
        '',
        directory,
        '源码目录必须是绝对路径',
      );
  function descriptor(
    source: WorkflowSource,
    name: string,
  ): WorkflowDescriptor {
    const directory =
      source === 'global'
        ? locations.globalDirectory
        : locations.projectDirectory;
    if (directory === undefined)
      throw new WorkflowError(
        'source-unavailable',
        `${source}:${name}`,
        null,
        '未提供项目共享源码目录',
      );
    return Object.freeze({
      source,
      name,
      reference: `${source}:${name}`,
      path: join(directory, `${name}.ts`),
    });
  }
  async function resolve(reference: string): Promise<WorkflowDescriptor> {
    const match = /^(global|project):([^:]+)$/.exec(reference);
    const source = match?.[1],
      name = match?.[2];
    if (
      (source !== 'global' && source !== 'project') ||
      !name ||
      !namePattern.test(name)
    )
      throw new WorkflowError(
        'reference',
        reference,
        null,
        '必须使用 global:<名称> 或 project:<名称>，名称只含字母、数字、下划线或连字符',
      );
    const entry = descriptor(source, name);
    try {
      if (!(await stat(entry.path)).isFile()) throw new Error('入口不是文件');
    } catch (cause) {
      throw new WorkflowError(
        absent(cause) ? 'not-found' : 'discovery',
        reference,
        entry.path,
        '无法读取指定来源的入口',
        { cause },
      );
    }
    return entry;
  }
  return {
    async list() {
      const entries: WorkflowDescriptor[] = [];
      for (const source of ['global', 'project'] as const) {
        const directory =
          source === 'global'
            ? locations.globalDirectory
            : locations.projectDirectory;
        if (directory === undefined) continue;
        let files;
        try {
          files = await readdir(directory, { withFileTypes: true });
        } catch (cause) {
          if (source === 'global' && absent(cause)) continue;
          throw new WorkflowError(
            'discovery',
            source,
            directory,
            '无法读取源码目录',
            { cause },
          );
        }
        for (const file of files) {
          if (!file.name.endsWith('.ts') || file.name.endsWith('.d.ts'))
            continue;
          const name = file.name.slice(0, -3);
          if (
            !namePattern.test(name) ||
            (!file.isFile() && !file.isSymbolicLink())
          )
            continue;
          entries.push(await resolve(`${source}:${name}`));
        }
      }
      return Object.freeze(
        entries.sort((a, b) =>
          a.reference < b.reference ? -1 : a.reference > b.reference ? 1 : 0,
        ),
      );
    },
    resolve,
    async load(reference) {
      const entry = await resolve(reference);
      let loaded: unknown;
      try {
        loaded = await tsImport(pathToFileURL(entry.path).href, {
          parentURL: import.meta.url,
          tsconfig: false,
        });
      } catch (cause) {
        throw new WorkflowError(
          'load',
          reference,
          entry.path,
          `源码或依赖加载失败：${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        );
      }
      if (
        typeof loaded !== 'object' ||
        loaded === null ||
        !('default' in loaded) ||
        typeof loaded.default !== 'function'
      )
        throw new WorkflowError(
          'entry',
          reference,
          entry.path,
          '默认导出必须是函数',
        );
      const command = publicCommand();
      try {
        if ('options' in loaded) {
          if (typeof loaded.options !== 'function')
            throw new Error('具名 options 必须是函数');
          // 已核验为函数；调用结果仍按 unknown 校验。
          const declareOptions = loaded.options as (
            registrar: WorkflowOptionRegistrar,
          ) => unknown;
          const result = await declareOptions(optionRegistrar(command));
          if (result !== undefined)
            throw new Error('options 声明不能返回业务值');
        }
        if (
          'workspaceAccess' in loaded &&
          typeof loaded.workspaceAccess !== 'function'
        )
          throw new Error('具名 workspaceAccess 必须是函数');
      } catch (cause) {
        throw new WorkflowError(
          'declaration',
          reference,
          entry.path,
          `选项或访问声明无效：${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        );
      }
      // 已核验为函数；返回的访问方式仍需校验。
      const access =
        'workspaceAccess' in loaded
          ? (loaded.workspaceAccess as (input: WorkflowInput) => unknown)
          : undefined;
      // 运行时只能证明函数入口；上下文能力和返回值由后续运行宿主校验。
      const run = loaded.default as LoadedWorkflow['entry'];
      return Object.freeze({
        ...entry,
        entry: run,
        help: () => command.name(`sofa run ${reference}`).helpInformation(),
        async parse(args: readonly string[]) {
          let parsed;
          try {
            parsed = parseInput(command, args);
          } catch (cause) {
            throw new WorkflowError(
              'options',
              reference,
              entry.path,
              `参数解析失败：${cause instanceof Error ? cause.message : String(cause)}`,
              { cause },
            );
          }
          let workspaceAccess: WorkspaceAccess = 'write';
          try {
            if (typeof access === 'function') {
              const result: unknown = await access(parsed.input);
              if (result !== 'read' && result !== 'write')
                throw new Error('访问方式必须为 read 或 write');
              workspaceAccess = result;
            }
          } catch (cause) {
            throw new WorkflowError(
              'access',
              reference,
              entry.path,
              `业务工作区访问声明失败：${cause instanceof Error ? cause.message : String(cause)}`,
              { cause },
            );
          }
          return Object.freeze({ ...parsed, workspaceAccess });
        },
      });
    },
  };
}
