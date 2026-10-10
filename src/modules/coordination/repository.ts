import { and, eq, or } from 'drizzle-orm';
import { resourceOccupancies } from '../storage/index.js';
import type { StorageExecutor } from '../storage/index.js';
import type { ResourceClaim, ResourceOccupancy } from './types.js';

export function occupancyRepository(db: StorageExecutor) {
  return {
    matching(claims: readonly ResourceClaim[]): ResourceOccupancy[] {
      return db
        .select()
        .from(resourceOccupancies)
        .where(
          or(
            ...claims.map((claim) =>
              and(
                eq(resourceOccupancies.resourceKind, claim.resourceKind),
                eq(resourceOccupancies.projectId, claim.projectId),
                eq(resourceOccupancies.resourceKey, claim.resourceKey),
              ),
            ),
          ),
        )
        .orderBy(resourceOccupancies.id)
        .all();
    },
    register(
      claims: readonly ResourceClaim[],
      runId: string,
      hostProcessId: number,
    ): ResourceOccupancy[] {
      const acquiredAt = new Date().toISOString();
      return db
        .insert(resourceOccupancies)
        .values(
          claims.map((claim) => ({
            ...claim,
            runId,
            hostProcessId,
            acquiredAt,
          })),
        )
        .returning()
        .all();
    },
    forRun(runId: string): ResourceOccupancy[] {
      return db
        .select()
        .from(resourceOccupancies)
        .where(eq(resourceOccupancies.runId, runId))
        .orderBy(resourceOccupancies.id)
        .all();
    },
    release(runId: string, hostProcessId: number): number {
      return db
        .delete(resourceOccupancies)
        .where(
          and(
            eq(resourceOccupancies.runId, runId),
            eq(resourceOccupancies.hostProcessId, hostProcessId),
          ),
        )
        .returning({ id: resourceOccupancies.id })
        .all().length;
    },
    list(): ResourceOccupancy[] {
      return db
        .select()
        .from(resourceOccupancies)
        .orderBy(resourceOccupancies.id)
        .all();
    },
  };
}
