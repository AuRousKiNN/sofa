import { eq } from 'drizzle-orm';
import {
  deliveryCheckpoints,
  deliveryReviews,
  deliveryPublications,
  scopeAcceptances,
} from '../storage/index.js';
import type { StorageDatabase, StorageExecutor } from '../storage/index.js';
import {
  checkpoint,
  facts,
  json,
  publicationContents,
  receiptContents,
  object,
  value,
} from './values.js';
export function buildRepository(db: StorageExecutor) {
  return {
    checkpoint(runId: string) {
      const row = db
        .select()
        .from(deliveryCheckpoints)
        .where(eq(deliveryCheckpoints.runId, runId))
        .get();
      return (
        row && {
          ...row,
          checkpoint: json(row.checkpoint, checkpoint),
          facts: json(row.facts, facts),
        }
      );
    },
    start(row: typeof deliveryCheckpoints.$inferInsert) {
      db.insert(deliveryCheckpoints).values(row).run();
    },
    save(runId: string, row: Partial<typeof deliveryCheckpoints.$inferInsert>) {
      db.update(deliveryCheckpoints)
        .set(row)
        .where(eq(deliveryCheckpoints.runId, runId))
        .run();
    },
    review(row: typeof deliveryReviews.$inferInsert) {
      db.insert(deliveryReviews).values(row).run();
    },
    reviewForCall(callId: number) {
      const row = db
        .select()
        .from(deliveryReviews)
        .where(eq(deliveryReviews.callId, callId))
        .get();
      return row && { ...row, contents: json(row.contents, receiptContents) };
    },
    reviews(runId: string) {
      return db
        .select()
        .from(deliveryReviews)
        .where(eq(deliveryReviews.runId, runId))
        .orderBy(deliveryReviews.id)
        .all()
        .map((row) => ({
          ...row,
          contents: json(row.contents, receiptContents),
        }));
    },
    createPublication(row: typeof deliveryPublications.$inferInsert) {
      db.insert(deliveryPublications).values(row).run();
    },
    publication(runId: string, executionId?: string) {
      const rows = db
        .select()
        .from(deliveryPublications)
        .where(eq(deliveryPublications.runId, runId))
        .all();
      const row =
        executionId === undefined
          ? rows.at(-1)
          : rows.find((row) => row.executionId === executionId);
      return (
        row && { ...row, contents: json(row.contents, publicationContents) }
      );
    },
    updatePublication(
      executionId: string,
      row: Partial<typeof deliveryPublications.$inferInsert>,
    ) {
      db.update(deliveryPublications)
        .set(row)
        .where(eq(deliveryPublications.executionId, executionId))
        .run();
    },
    acceptance(row: typeof scopeAcceptances.$inferInsert) {
      const old = db
        .select()
        .from(scopeAcceptances)
        .where(eq(scopeAcceptances.executionId, row.executionId))
        .get();
      if (old) {
        if (old.contents !== row.contents)
          throw new Error('不可变范围验收内容冲突');
        return;
      }
      db.insert(scopeAcceptances).values(row).run();
    },
  };
}
export type DeliveryPublication = NonNullable<
  ReturnType<ReturnType<typeof buildRepository>['publication']>
>;
export type DeliveryCheckpointRecord = NonNullable<
  ReturnType<ReturnType<typeof buildRepository>['checkpoint']>
>;
export function deliveryDetails(database: StorageDatabase, runId: string) {
  const repo = buildRepository(database.db);
  const saved = repo.checkpoint(runId);
  const reviews = repo.reviews(runId);
  const retained =
    saved?.facts.reviewCallId == null
      ? undefined
      : repo.reviewForCall(saved.facts.reviewCallId);
  return {
    checkpoint: saved ?? null,
    reviews:
      retained && !reviews.some((row) => row.id === retained.id)
        ? [retained, ...reviews]
        : reviews,
    publications: database.db
      .select()
      .from(deliveryPublications)
      .where(eq(deliveryPublications.runId, runId))
      .all()
      .map((row) => ({
        ...row,
        contents: json(row.contents, publicationContents),
      })),
    acceptances: database.db
      .select()
      .from(scopeAcceptances)
      .where(eq(scopeAcceptances.runId, runId))
      .all()
      .map((row) => ({ ...row, contents: value(json(row.contents, object)) })),
  };
}
