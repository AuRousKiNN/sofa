import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type {
  AgentCallContext,
  AgentGateReport,
  AgentOutput,
  RunContext,
  WorkflowInput,
} from 'sofa';
import { readRequestBinding } from './request.js';
import { roleOutput } from './role-output.js';

export type PromptRole = 'builder' | 'scout' | 'reviewer' | 'decomposer';
export function promptRole(input: WorkflowInput): PromptRole {
  const role = input.options.agent ?? 'builder';
  if (
    role !== 'builder' &&
    role !== 'scout' &&
    role !== 'reviewer' &&
    role !== 'decomposer'
  )
    throw new Error(
      'prompt 只能选择 builder、scout、reviewer、decomposer；planner/documenter 需要绑定业务入口',
    );
  if (Object.keys(input.options).some((name) => name !== 'agent'))
    throw new Error('prompt 存在未知业务选项');
  return role;
}
function within(root: string, path: string): boolean {
  const part = relative(root, path);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}
/** 规格使用无别名、无越界的仓库相对 POSIX 路径；输出与规格固定绑定。 */
async function decomposition(ctx: RunContext, input: WorkflowInput) {
  const spec = input.positionals[0];
  if (
    input.positionals.length !== 1 ||
    !spec ||
    spec.includes('\0') ||
    spec.includes('\\') ||
    isAbsolute(spec) ||
    spec.split('/').some((part) => !part || part === '.' || part === '..') ||
    !spec.endsWith('.md')
  )
    throw new Error('decomposer 需要执行工作树内的相对 .md 规格路径');
  const path = resolve(ctx.workspacePath, spec);
  if ((await realpath(path)) !== path || !(await lstat(path)).isFile())
    throw new Error('decomposer 规格必须是无符号链接的普通文件');
  const outputDirectory = spec.slice(0, -3) + '.tickets';
  const outputPath = resolve(ctx.workspacePath, outputDirectory);
  try {
    if (
      (await realpath(outputPath)) !== outputPath ||
      !(await lstat(outputPath)).isDirectory()
    )
      throw new Error('decomposer 输出目录必须是无符号链接的目录');
  } catch (cause) {
    if (!(cause instanceof Error && 'code' in cause && cause.code === 'ENOENT'))
      throw cause;
    if ((await realpath(dirname(outputPath))) !== dirname(outputPath))
      throw new Error('decomposer 输出父目录存在别名', { cause });
  }
  return { spec: { path: spec }, outputDirectory, readonlyPath: path };
}

/** 报告必须实际写在本次调用的本机目录，声明的其他工件必须存在。 */
async function artifacts(
  output: AgentOutput,
  context: AgentCallContext,
  role: PromptRole,
): Promise<AgentGateReport> {
  const violations: string[] = [];
  const report = join(context.reportDirectory, role + '.md');
  if (
    !output.artifacts.some(
      (artifact) => resolve(context.workspacePath, artifact.path) === report,
    )
  )
    violations.push(`artifacts 必须包含本次报告 ${report}`);
  for (const path of new Set([
    report,
    ...output.artifacts.map((artifact) =>
      resolve(context.workspacePath, artifact.path),
    ),
  ])) {
    try {
      const stat = await lstat(path);
      if (
        !stat.isFile() ||
        (await realpath(path)) !== path ||
        (path === report && !stat.size)
      )
        violations.push(`工件必须是实际普通文件，报告不能为空：${path}`);
    } catch (cause) {
      if (!(
        cause instanceof Error &&
        'code' in cause &&
        cause.code === 'ENOENT'
      ))
        throw cause;
      violations.push(`工件不存在：${path}`);
    }
  }
  return { violations };
}
export async function runRole(
  ctx: RunContext,
  input: WorkflowInput,
  role: PromptRole,
  entry: 'scout' | 'prompt',
): Promise<0 | 1 | 2> {
  let request: string, readonlyPaths: string[];
  let binding: Awaited<ReturnType<typeof decomposition>> | undefined;
  try {
    if (role === 'decomposer') {
      binding = await decomposition(ctx, input);
      request = input.positionals[0] ?? '';
      readonlyPaths = [binding.readonlyPath];
    } else {
      const resolved = await readRequestBinding(
        { ...input, options: {} },
        ctx.startupDirectory,
        entry,
      );
      request = resolved.request;
      readonlyPaths = resolved.filePath ? [resolved.filePath] : [];
    }
  } catch (cause) {
    ctx.log({ error: cause instanceof Error ? cause.message : String(cause) });
    return 2;
  }
  await ctx.phase(
    {
      name: 'request',
      kind: 'engineer',
      owner: 'engineer',
      description: '记录工程师请求及选定角色',
    },
    (phase) => {
      phase.log({ input: request, role });
      return Promise.resolve();
    },
  );
  if (binding)
    await ctx.phase(
      {
        name: 'decomposition_input',
        kind: 'code',
        owner: 'workflow',
        description: '固定只读规格和任务输出目录',
      },
      (phase) => {
        phase.log({
          spec: binding.spec,
          outputDirectory: binding.outputDirectory,
        });
        return Promise.resolve();
      },
    );
  const contract = roleOutput(role);
  const instructions = await readFile(
    new URL(`../prompts/${role}.md`, import.meta.url),
    'utf8',
  );
  const target = binding;
  await ctx.phase(
    {
      name: role === 'decomposer' ? 'decompose' : entry,
      kind: 'agent',
      owner: role,
      description:
        role === 'scout'
          ? '调查位置与证据并保存本机报告，业务只读'
          : `执行 ${role} 请求并保存结构化结果和本机报告`,
    },
    async (phase) => {
      const output = await phase.call({
        prompt: target
          ? `分解绑定规格，规格原文由 ${target.spec.path} 读取。\n${JSON.stringify({ spec: target.spec, outputDirectory: target.outputDirectory })}`
          : request,
        developerInstructions: instructions,
        outputSchema: contract.schema,
        validate: contract.validate,
        readonlyPaths,
        ...(target
          ? {
              target: {
                kind: 'directory' as const,
                path: target.outputDirectory,
              },
            }
          : {}),
        gates: [
          async (output, context) => {
            const report = await artifacts(output, context, role);
            const violations = [...report.violations];
            if (target && 'ticketSetPath' in output) {
              const path = resolve(context.workspacePath, output.ticketSetPath);
              if (
                !within(
                  resolve(context.workspacePath, target.outputDirectory),
                  path,
                ) ||
                !output.artifacts.some(
                  (artifact) =>
                    resolve(context.workspacePath, artifact.path) === path,
                )
              )
                violations.push('任务集合必须在绑定输出目录内，并列入实际工件');
            }
            return { violations };
          },
        ],
      });
      phase.log({
        role,
        status: output.status,
        summary: output.summary,
        artifacts: output.artifacts.map((artifact) => artifact.path),
      });
      return output;
    },
  );
  return ctx.finish();
}
