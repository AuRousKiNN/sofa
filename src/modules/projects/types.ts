import type { AcquireOptions } from '../coordination/index.js';
import type { Configuration } from '../configuration/index.js';
import type { StorageDatabase } from '../storage/index.js';
import type { Workspaces, WorkspaceIdentity } from '../workspaces/index.js';

export interface Project {
  readonly projectId: string;
  readonly commonDirectory: string;
  readonly mainWorkspacePath: string;
  readonly installationPath: string;
  readonly databasePath: string;
  readonly workflowsPath: string;
  readonly indexesPath: string;
  readonly selected: WorkspaceIdentity;
}
export type ProjectErrorReason =
  | 'not-initialized'
  | 'installation-invalid'
  | 'file-conflict'
  | 'identity-choice'
  | 'registration-conflict'
  | 'active-resources';
export class ProjectError extends Error {
  constructor(
    readonly reason: ProjectErrorReason,
    readonly paths: readonly string[],
    message: string,
    options?: ErrorOptions,
  ) {
    super(
      `项目 ${reason}：${message}${paths.length ? `\n${paths.join('\n')}` : ''}`,
      options,
    );
    this.name = 'ProjectError';
  }
}
export interface ProjectsOptions {
  /** 全局库和受管工作区能力由 bootstrap 组装，生命周期由调用者管理。 */
  readonly globalDatabase: StorageDatabase;
  /** 组装方在业务与进程收尾后释放此宿主取得的锁。 */
  readonly host: AcquireOptions['host'];
  readonly workspaces: Pick<Workspaces, 'inspect' | 'inspectProject'>;
}
export interface Projects {
  /** 绝对目录，可为关联工作树子目录。普通使用只读取已有安装，失败不补齐。 */
  locate(directory: string): Promise<Project>;
  /** 先保存身份、补齐安装、最后登记；重复及并发初始化保留身份与已有内容。 */
  initialize(
    directory: string,
    options?: { readonly newIdentity?: boolean },
  ): Promise<Project>;
  /** 安装必须已有身份。旧位置仍存在时，必须 move 才允许迁移原身份。 */
  relink(
    directory: string,
    options?: { readonly move?: boolean },
  ): Promise<Project>;
  /** 连接只在回调内有效，正常/异常均关闭；回调完成前调用者等待此 Promise。 */
  withConfiguration<T>(
    directory: string,
    action: (configuration: Configuration, project: Project) => T | Promise<T>,
  ): Promise<T>;
}
