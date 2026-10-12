import { and, asc, eq } from 'drizzle-orm';
import {
  decompositionBindings,
  decompositionPublications,
  taskIndex,
} from '../storage/index.js';
import type { StorageDatabase, StorageExecutor } from '../storage/index.js';
import type { DecompositionPublication, TaskDefinition } from './types.js';
function strings(value: unknown): readonly string[] {
  if (!Array.isArray(value)) throw new Error('持久化任务引用必须是数组');
  return value.map((item: unknown) => {
    if (typeof item !== 'string') throw new Error('持久化任务引用必须是字符串');
    return item;
  });
}
function publication(
  row: typeof decompositionPublications.$inferSelect,
): DecompositionPublication {
  const parsed: unknown = JSON.parse(row.contents);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('拆分登记内容必须是对象');
  const contents: Record<string, string | null> = {};
  for (const key of [
    'definitionsBefore',
    'definitionsAfter',
    'payload',
    'overviewBefore',
    'overviewAfter',
    'indexBefore',
    'indexAfter',
  ]) {
    const item: unknown = Reflect.get(parsed, key);
    if (item !== null && typeof item !== 'string')
      throw new Error('拆分登记字段无效');
    contents[key] = item;
  }
  if (typeof contents.payload !== 'string')
    throw new Error('拆分登记缺少任务元数据');
  const payload: unknown = JSON.parse(contents.payload);
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload))
    throw new Error('拆分任务元数据无效');
  const members: unknown = Reflect.get(payload, 'tickets');
  if (!Array.isArray(members)) throw new Error('拆分任务列表无效');
  const tasks = members.map((value: unknown): TaskDefinition => {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
      throw new Error('持久化任务必须是对象');
    const ticket: Record<string, unknown> = Object.fromEntries(
      Object.entries(value),
    );
    if (
      typeof ticket.id !== 'string' ||
      typeof ticket.path !== 'string' ||
      typeof ticket.sha256 !== 'string' ||
      typeof ticket.revision !== 'number' ||
      !Number.isSafeInteger(ticket.revision) ||
      ticket.revision < 1 ||
      (ticket.kind !== 'behavior' &&
        ticket.kind !== 'refactor' &&
        ticket.kind !== 'integration') ||
      (ticket.profile !== 'standard' && ticket.profile !== 'critical')
    )
      throw new Error('持久化任务字段无效');
    return {
      id: ticket.id,
      path: ticket.path,
      sha256: ticket.sha256,
      revision: ticket.revision,
      kind: ticket.kind,
      profile: ticket.profile,
      blockedBy: strings(ticket.blockedBy),
      requirements: strings(ticket.requirements),
    };
  });
  return { ...row, contents, tasks };
}
export function decompositionRepository(db: StorageExecutor) {
  return {
    binding: (runId: string) =>
      db
        .select()
        .from(decompositionBindings)
        .where(eq(decompositionBindings.runId, runId))
        .get(),
    bind: (row: typeof decompositionBindings.$inferInsert) =>
      db.insert(decompositionBindings).values(row).run(),
    published: (runId: string) =>
      db
        .select()
        .from(decompositionPublications)
        .where(eq(decompositionPublications.runId, runId))
        .get(),
    register(row: typeof decompositionPublications.$inferInsert) {
      const saved = db
        .insert(decompositionPublications)
        .values(row)
        .returning()
        .get();
      if (!saved) throw new Error('任务集合登记未保存');
      return publication(saved);
    },
    progress(id: number, state: DecompositionPublication['state']) {
      db.update(decompositionPublications)
        .set({ state })
        .where(eq(decompositionPublications.id, id))
        .run();
    },
    error(id: number, error: string) {
      db.update(decompositionPublications)
        .set({ error })
        .where(eq(decompositionPublications.id, id))
        .run();
    },
    index(row: typeof taskIndex.$inferInsert) {
      db.delete(taskIndex)
        .where(
          and(
            eq(taskIndex.projectId, row.projectId),
            eq(taskIndex.workspacePath, row.workspacePath),
            eq(taskIndex.specKey, row.specKey),
          ),
        )
        .run();
      db.insert(taskIndex).values(row).run();
    },
  };
}
export function listDecompositionPublications(
  database: StorageDatabase,
  runId: string,
): readonly DecompositionPublication[] {
  return database.db
    .select()
    .from(decompositionPublications)
    .where(eq(decompositionPublications.runId, runId))
    .orderBy(asc(decompositionPublications.id))
    .all()
    .map(publication);
}
