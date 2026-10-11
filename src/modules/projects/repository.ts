import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { eq, or } from 'drizzle-orm';
import { listResourceOccupancies } from '../coordination/index.js';
import { projects, projectIdentity } from '../storage/index.js';
import type { StorageDatabase, StorageExecutor } from '../storage/index.js';
import { ProjectError } from './types.js';

export type Registration = typeof projects.$inferSelect;
export type Identity = typeof projectIdentity.$inferSelect;
export function readIdentity(database: StorageDatabase): Identity | undefined {
  const row = database.db.select().from(projectIdentity).get();
  if (
    row &&
    (!row.projectId.trim() ||
      row.projectId.includes('\0') ||
      (row.commonDirectory !== null && !isAbsolute(row.commonDirectory)))
  )
    throw new ProjectError(
      'installation-invalid',
      [database.path],
      '项目身份或仓库绑定无效',
    );
  return row;
}
export function saveIdentity(
  database: StorageDatabase,
  commonDirectory: string,
  mode: 'init' | 'new' | 'relink',
  recoveredProjectId?: string,
): Identity {
  return database.transaction((db) => {
    const existing = readIdentity(database);
    if (!existing) {
      if (mode === 'relink')
        throw new ProjectError(
          'not-initialized',
          [database.path],
          '项目库没有稳定身份，请先初始化',
        );
      db.insert(projectIdentity)
        .values({
          projectId: recoveredProjectId ?? randomUUID(),
          commonDirectory,
        })
        .run();
    } else if (existing.commonDirectory !== commonDirectory) {
      if (mode === 'init' && existing.commonDirectory !== null)
        throw new ProjectError(
          'identity-choice',
          [database.path, existing.commonDirectory],
          '仓库已移动或复制；请使用 project relink（迁移原身份）或 project init --new-identity（新项目）',
        );
      db.update(projectIdentity)
        .set({
          commonDirectory,
          ...(mode === 'new' ? { projectId: randomUUID() } : {}),
        })
        .where(eq(projectIdentity.singleton, 1))
        .run();
    }
    const saved = readIdentity(database);
    if (!saved) throw new Error('项目身份保存后缺失');
    return saved;
  });
}
export function registrations(db: StorageExecutor) {
  return {
    byCommon(commonDirectory: string) {
      return db
        .select()
        .from(projects)
        .where(eq(projects.commonDirectory, commonDirectory))
        .get();
    },
    byMain(mainWorkspacePath: string) {
      return db
        .select()
        .from(projects)
        .where(eq(projects.mainWorkspacePath, mainWorkspacePath))
        .get();
    },
    byId(projectId: string) {
      return db
        .select()
        .from(projects)
        .where(eq(projects.projectId, projectId))
        .get();
    },
    conflicting(
      projectId: string,
      mainWorkspacePath: string,
      commonDirectory: string,
    ) {
      return db
        .select()
        .from(projects)
        .where(
          or(
            eq(projects.mainWorkspacePath, mainWorkspacePath),
            eq(projects.commonDirectory, commonDirectory),
          ),
        )
        .all()
        .find((row) => row.projectId !== projectId);
    },
  };
}
export function register(
  database: StorageDatabase,
  value: Registration,
  expected: Registration | undefined,
): void {
  database.transaction((db) => {
    const repo = registrations(db);
    const conflict = repo.conflicting(
      value.projectId,
      value.mainWorkspacePath,
      value.commonDirectory ?? '',
    );
    if (conflict)
      throw new ProjectError(
        'registration-conflict',
        [conflict.mainWorkspacePath],
        `安装位置或仓库已登记给另一项目：${conflict.projectId}`,
      );
    if (
      listResourceOccupancies(database).some(
        (row) => row.projectId === value.projectId,
      )
    )
      throw new ProjectError(
        'active-resources',
        [],
        '项目仍有资源占用；先完成运行或显式处理遗留现场',
      );
    const current = repo.byId(value.projectId);
    if (
      current?.commonDirectory === value.commonDirectory &&
      current.mainWorkspacePath === value.mainWorkspacePath
    )
      return;
    if (JSON.stringify(current) !== JSON.stringify(expected))
      throw new ProjectError(
        'registration-conflict',
        [],
        '登记在操作期间发生变化，请重新核查后重试',
      );
    db.insert(projects)
      .values(value)
      .onConflictDoUpdate({
        target: projects.projectId,
        set: {
          mainWorkspacePath: value.mainWorkspacePath,
          commonDirectory: value.commonDirectory,
        },
      })
      .run();
  });
}
