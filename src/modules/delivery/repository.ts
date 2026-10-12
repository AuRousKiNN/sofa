import { and, asc, eq } from 'drizzle-orm';
import {
  specificationBindings,
  specificationPublications,
  specificationIndex,
} from '../storage/index.js';
import type { StorageDatabase, StorageExecutor } from '../storage/index.js';
import type { SpecificationPublication } from './types.js';

function publication(
  row: typeof specificationPublications.$inferSelect,
): SpecificationPublication {
  const contents: unknown = JSON.parse(row.contents);
  // 发布内容由本 Module 写入，只接收经过结构核对的文档前后值。
  if (
    contents === null ||
    typeof contents !== 'object' ||
    Array.isArray(contents)
  )
    throw new TypeError('规格发布内容必须是对象');
  const fields: Record<string, string | null> = {};
  for (const name of [
    'specBefore',
    'specAfter',
    'overviewBefore',
    'overviewAfter',
    'indexBefore',
    'indexAfter',
  ]) {
    const item: unknown = Reflect.get(contents, name);
    if (item !== null && typeof item !== 'string')
      throw new TypeError('规格发布内容字段无效');
    fields[name] = item;
  }
  return { ...row, contents: fields };
}
export function planningRepository(db: StorageExecutor) {
  return {
    binding: (runId: string) =>
      db
        .select()
        .from(specificationBindings)
        .where(eq(specificationBindings.runId, runId))
        .get(),
    bind: (row: typeof specificationBindings.$inferInsert) =>
      db.insert(specificationBindings).values(row).run(),
    latest: (runId: string) =>
      db
        .select()
        .from(specificationPublications)
        .where(eq(specificationPublications.runId, runId))
        .orderBy(asc(specificationPublications.id))
        .all()
        .at(-1),
    register(row: typeof specificationPublications.$inferInsert) {
      const saved = db
        .insert(specificationPublications)
        .values(row)
        .returning()
        .get();
      if (!saved) throw new Error('规格登记未保存');
      return publication(saved);
    },
    progress(id: number, state: SpecificationPublication['state']) {
      db.update(specificationPublications)
        .set({ state })
        .where(eq(specificationPublications.id, id))
        .run();
    },
    error(id: number, error: string) {
      db.update(specificationPublications)
        .set({ error })
        .where(eq(specificationPublications.id, id))
        .run();
    },
    index(
      projectId: string,
      workspacePath: string,
      rows: readonly Omit<
        typeof specificationIndex.$inferInsert,
        'projectId' | 'workspacePath'
      >[],
    ) {
      db.delete(specificationIndex)
        .where(
          and(
            eq(specificationIndex.projectId, projectId),
            eq(specificationIndex.workspacePath, workspacePath),
          ),
        )
        .run();
      for (const row of rows)
        db.insert(specificationIndex)
          .values({ ...row, projectId, workspacePath })
          .run();
    },
  };
}
export function listSpecificationPublications(
  database: StorageDatabase,
  runId: string,
): readonly SpecificationPublication[] {
  return database.db
    .select()
    .from(specificationPublications)
    .where(eq(specificationPublications.runId, runId))
    .orderBy(asc(specificationPublications.id))
    .all()
    .map(publication);
}
