import { and, eq } from 'drizzle-orm';
import { resourceOccupancies } from '../storage/index.js';
import type { StorageExecutor } from '../storage/index.js';
import type { ResourceClaim, ResourceOccupancy } from './types.js';

export function occupancyRepository(db: StorageExecutor) {
  return {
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
