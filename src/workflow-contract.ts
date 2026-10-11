export interface ArtifactRef {
  readonly path: string;
}

/** 宿主只解析参数；请求、规格及任务的业务组合仍由工作流校验。 */
export interface WorkflowInput {
  readonly positionals: readonly string[];
  readonly options: Readonly<Record<string, unknown>>;
}

/** 普通代码注册选项，flags 沿用 Commander 的长选项及可选短名语法。 */
export interface WorkflowOptionRegistrar {
  option(
    flags: string,
    description: string,
    parse?: (value: string) => unknown,
    defaultValue?: unknown,
  ): WorkflowOptionRegistrar;
}
export type WorkflowOptionsDeclaration = (
  options: WorkflowOptionRegistrar,
) => void | Promise<void>;

/** read 为显式业务只读；省略声明时独占，能力保护由运行宿主落实。 */
export type WorkspaceAccess = 'read' | 'write';
export type WorkspaceAccessDeclaration = (
  input: WorkflowInput,
) => WorkspaceAccess | Promise<WorkspaceAccess>;
