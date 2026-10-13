import { join } from 'node:path';
import { createConfiguration } from '../configuration/index.js';
import {
  acquireResources,
  hasActiveProjectResources,
} from '../coordination/index.js';
import { WorkspaceError } from '../workspaces/index.js';
import type { ProjectWorkspace } from '../workspaces/index.js';
import {
  createProject,
  directory,
  excludeInstallation,
  exists,
  installationConflicts,
  openProject,
} from './files.js';
import {
  readIdentity,
  register,
  registrations,
  saveIdentity,
} from './repository.js';
import type { Identity, Registration } from './repository.js';
import { ProjectError } from './types.js';
import type { Project, Projects, ProjectsOptions } from './types.js';

export type InstallationStep =
  | 'identity-saved'
  | 'directories-ready'
  | 'configuration-validated'
  | 'exclusion-ready'
  | 'registered';
/** 内部故障注入 seam，不经 Module Interface 导出。 */
export function createProjectsImplementation(
  options: ProjectsOptions,
  afterStep: (step: InstallationStep) => void | Promise<void> = () => {},
): Projects {
  const { globalDatabase, workspaces } = options;
  if (globalDatabase.scope !== 'global')
    throw new TypeError('项目登记必须使用全局库');
  async function inspect<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (cause) {
      if (
        cause instanceof WorkspaceError &&
        cause.operation === 'inspect' &&
        (cause.command === null ||
          (cause.command.result?.status === 'exited' &&
            cause.command.result.exitCode === 128 &&
            cause.command.result.stopReason === null &&
            cause.command.result.errors.length === 0))
      )
        throw new ProjectError(
          'not-initialized',
          [cause.path],
          '需要有效的 Git 工作树',
          { cause },
        );
      throw cause;
    }
  }
  function describe(layout: ProjectWorkspace, projectId: string): Project {
    const installationPath = join(layout.mainWorkspacePath, '.sofa');
    return Object.freeze({
      projectId,
      commonDirectory: layout.commonDirectory,
      mainWorkspacePath: layout.mainWorkspacePath,
      installationPath,
      databasePath: join(installationPath, 'project.db'),
      workflowsPath: join(installationPath, 'workflows'),
      indexesPath: join(installationPath, 'indexes'),
      selected: Object.freeze({
        workspacePath: layout.workspacePath,
        commonDirectory: layout.commonDirectory,
      }),
    });
  }
  function preflight(layout: ProjectWorkspace): void {
    const conflicts = [
      ...layout.trackedInstallationPaths,
      ...installationConflicts(
        join(layout.mainWorkspacePath, '.sofa'),
        layout.excludePath,
      ),
    ];
    if (conflicts.length)
      throw new ProjectError(
        'file-conflict',
        conflicts,
        '共享安装存在同名文件、未知配置或 Git 跟踪冲突；请明确处理后重试',
      );
  }
  async function install(
    directoryPath: string,
    mode: 'init' | 'new' | 'relink',
    move: boolean,
  ): Promise<Project> {
    const layout = await inspect(() =>
      workspaces.inspectProject(directoryPath),
    );
    const claim = acquireResources(globalDatabase, {
      host: options.host,
      resources: [
        ...new Set([layout.workspacePath, layout.mainWorkspacePath]),
      ].map((path) => ({
        resource: {
          kind: 'workspace',
          projectId: layout.commonDirectory,
          path,
        },
        access: 'write',
      })),
    });
    if (claim.status === 'conflict')
      throw new ProjectError(
        'active-resources',
        [layout.mainWorkspacePath],
        '项目主工作树正被占用',
      );
    preflight(layout);
    const initial = describe(layout, '');
    if (mode === 'relink' && !exists(initial.databasePath))
      throw new ProjectError(
        'not-initialized',
        [initial.databasePath],
        '重关联需要已有项目库，请先初始化',
      );
    const database = exists(initial.databasePath)
      ? openProject(initial.databasePath)
      : undefined;
    let identity: Identity | undefined;
    let expected: Registration | undefined;
    try {
      if (database) {
        // 未知 schema/配置必须在修改身份、目录及登记前拒绝。
        createConfiguration({ globalDatabase, projectDatabase: database }).list(
          'project',
        );
        identity = readIdentity(database);
      }
      const repo = registrations(globalDatabase.db);
      if (identity) {
        expected = repo.byId(identity.projectId);
        if (
          identity.commonDirectory !== null &&
          identity.commonDirectory !== layout.commonDirectory &&
          mode === 'init'
        )
          throw new ProjectError(
            'identity-choice',
            [identity.commonDirectory, layout.commonDirectory],
            '仓库已移动或复制，请使用 project relink 或 project init --new-identity',
          );
        if (
          expected &&
          ((expected.commonDirectory !== null &&
            expected.commonDirectory !== layout.commonDirectory) ||
            expected.mainWorkspacePath !== layout.mainWorkspacePath)
        ) {
          if (mode === 'init')
            throw new ProjectError(
              'identity-choice',
              [expected.mainWorkspacePath],
              '身份已在其他位置登记，请显式重关联或选择新身份',
            );
          if (mode === 'relink' && exists(expected.mainWorkspacePath) && !move)
            throw new ProjectError(
              'identity-choice',
              [expected.mainWorkspacePath],
              '原位置仍存在；迁移原身份使用 project relink --move，新项目使用 project init --new-identity',
            );
        }
        if (
          mode === 'new' &&
          identity.commonDirectory === layout.commonDirectory &&
          expected &&
          expected.commonDirectory !== layout.commonDirectory
        )
          throw new ProjectError(
            'identity-choice',
            [],
            '不能在原项目直接重建身份；仅对复制目录使用 --new-identity',
          );
        if (
          hasActiveProjectResources(
            globalDatabase,
            identity.projectId,
            options.host,
          )
        )
          throw new ProjectError(
            'active-resources',
            [],
            '身份仍有活动文件锁，不能迁移或更换身份',
          );
      }
      const claimed = repo.byCommon(layout.commonDirectory);
      const occupiedPath = repo.byMain(layout.mainWorkspacePath);
      if (
        occupiedPath &&
        occupiedPath.projectId !== identity?.projectId &&
        occupiedPath.commonDirectory !== layout.commonDirectory
      )
        throw new ProjectError(
          'registration-conflict',
          [layout.mainWorkspacePath],
          '共享安装位置已被另一项目登记',
        );
      if (!identity && claimed) {
        if (
          claimed.mainWorkspacePath !== layout.mainWorkspacePath ||
          mode === 'new'
        )
          throw new ProjectError(
            'registration-conflict',
            [claimed.mainWorkspacePath],
            '已有仓库登记与安装不符；拒绝建立另一身份',
          );
        if (
          hasActiveProjectResources(
            globalDatabase,
            claimed.projectId,
            options.host,
          )
        )
          throw new ProjectError(
            'active-resources',
            [],
            '项目仍有资源占用，不能重建缺失安装',
          );
        expected = claimed;
      }
      if (identity && claimed && claimed.projectId !== identity.projectId)
        throw new ProjectError(
          'registration-conflict',
          [claimed.mainWorkspacePath],
          '仓库已有登记；安装缺失或身份不符，请核查后处理，拒绝建立另一身份',
        );
      if (database)
        identity = saveIdentity(
          database,
          layout.commonDirectory,
          mode,
          expected?.projectId,
        );
    } finally {
      database?.close();
    }
    if (!identity) {
      const created = createProject(
        initial.databasePath,
        layout.commonDirectory,
        expected?.projectId,
      );
      try {
        identity = saveIdentity(created, layout.commonDirectory, mode);
      } finally {
        created.close();
      }
    }
    const project = describe(layout, identity.projectId);
    await afterStep('identity-saved');
    const checked = await inspect(() =>
      workspaces.inspectProject(directoryPath),
    );
    preflight(checked);
    if (
      checked.mainWorkspacePath !== project.mainWorkspacePath ||
      checked.commonDirectory !== project.commonDirectory
    )
      throw new ProjectError(
        'installation-invalid',
        [project.installationPath],
        '安装期间工作区身份发生变化',
      );
    directory(project.workflowsPath);
    directory(project.indexesPath);
    await afterStep('directories-ready');
    const configurationDatabase = openProject(project.databasePath);
    try {
      createConfiguration({
        globalDatabase,
        projectDatabase: configurationDatabase,
      }).list('project');
    } finally {
      configurationDatabase.close();
    }
    await afterStep('configuration-validated');
    excludeInstallation(layout.excludePath);
    const prepared = await workspaces.inspectProject(directoryPath);
    preflight(prepared);
    if (
      prepared.mainWorkspacePath !== project.mainWorkspacePath ||
      prepared.commonDirectory !== project.commonDirectory
    )
      throw new ProjectError(
        'installation-invalid',
        [project.installationPath],
        '安装期间工作区身份发生变化',
      );
    if (!prepared.installationIgnored)
      throw new ProjectError(
        'file-conflict',
        [layout.excludePath, join(project.mainWorkspacePath, '.gitignore')],
        '用户 Git 规则使共享安装仍未被排除，请明确处理',
      );
    await afterStep('exclusion-ready');
    // 新身份不更新原项目登记；同位置并发初始化的相同登记可幂等提交。
    if (
      hasActiveProjectResources(globalDatabase, project.projectId, options.host)
    )
      throw new ProjectError(
        'active-resources',
        [],
        '项目仍有活动文件锁，不能完成登记',
      );
    register(
      globalDatabase,
      {
        projectId: project.projectId,
        commonDirectory: project.commonDirectory,
        mainWorkspacePath: project.mainWorkspacePath,
      },
      project.projectId === expected?.projectId ? expected : undefined,
    );
    await afterStep('registered');
    return project;
  }
  async function locate(directoryPath: string): Promise<Project> {
    const selected = await inspect(() => workspaces.inspect(directoryPath));
    const saved = registrations(globalDatabase.db).byCommon(
      selected.commonDirectory,
    );
    if (!saved)
      throw new ProjectError(
        'not-initialized',
        [selected.workspacePath],
        '没有项目登记；请显式 project init 或 project relink',
      );
    if (!exists(saved.mainWorkspacePath))
      throw new ProjectError(
        'installation-invalid',
        [saved.mainWorkspacePath],
        '共享安装位置失效，请显式重关联',
      );
    const layout = await inspect(() =>
      workspaces.inspectProject(directoryPath),
    );
    if (saved.mainWorkspacePath !== layout.mainWorkspacePath)
      throw new ProjectError(
        'installation-invalid',
        [saved.mainWorkspacePath],
        '登记与 Git 主工作区不符，请重新关联',
      );
    preflight(layout);
    const project = describe(layout, saved.projectId);
    if (
      !exists(project.workflowsPath) ||
      !exists(project.indexesPath) ||
      !layout.installationIgnored
    )
      throw new ProjectError(
        'installation-invalid',
        [project.installationPath],
        '共享安装未完整准备，请显式 project init 补齐',
      );
    const database = openProject(project.databasePath);
    try {
      const identity = readIdentity(database);
      if (
        identity?.projectId !== project.projectId ||
        identity.commonDirectory !== project.commonDirectory
      )
        throw new ProjectError(
          'installation-invalid',
          [project.databasePath],
          '项目库身份与全局登记不符',
        );
      createConfiguration({ globalDatabase, projectDatabase: database }).list(
        'project',
      );
    } finally {
      database.close();
    }
    return project;
  }
  return {
    locate,
    initialize: (path, input = {}) =>
      install(path, input.newIdentity ? 'new' : 'init', false),
    relink: (path, input = {}) => install(path, 'relink', input.move ?? false),
    async withConfiguration(path, action) {
      const project = await locate(path);
      const database = openProject(project.databasePath);
      try {
        const identity = readIdentity(database);
        if (
          identity?.projectId !== project.projectId ||
          identity.commonDirectory !== project.commonDirectory
        )
          throw new ProjectError(
            'installation-invalid',
            [project.databasePath],
            '配置打开时身份发生变化',
          );
        return await action(
          createConfiguration({ globalDatabase, projectDatabase: database }),
          project,
        );
      } finally {
        database.close();
      }
    },
  };
}
export function createProjects(options: ProjectsOptions): Projects {
  return createProjectsImplementation(options);
}
