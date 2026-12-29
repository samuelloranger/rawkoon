import type { ExpressionBuilder } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";

/** A claim this old belongs to an approval that died, and can be taken over. */
export const CLAIM_TTL_MS = 10 * 60 * 1000;

/**
 * A request being approved stays `pending` and carries `decidedAt`, so nothing
 * reads it as decided. True for a row no approval holds right now.
 */
export function unclaimed(eb: ExpressionBuilder<DB, "mediaRequests">) {
  return eb.or([
    eb("status", "!=", "pending"),
    eb("decidedAt", "is", null),
    eb("decidedAt", "<", new Date(Date.now() - CLAIM_TTL_MS)),
  ]);
}

/** Takes a pending request before any side effect; null when someone else has it. */
export async function claimRequest(
  id: number,
  adminId: string,
): Promise<Date | null> {
  const claimedAt = new Date();
  const claimed = await db
    .updateTable("mediaRequests")
    .set({ decidedById: adminId, decidedAt: claimedAt })
    .where("id", "=", id)
    .where("status", "=", "pending")
    .where(unclaimed)
    .returning("id")
    .executeTakeFirst();
  return claimed ? claimedAt : null;
}

/** Drops a claim whose approval did not go through. */
export async function releaseRequest(
  id: number,
  claimedAt: Date,
): Promise<void> {
  await db
    .updateTable("mediaRequests")
    .set({ decidedById: null, decidedAt: null })
    .where("id", "=", id)
    .where("status", "=", "pending")
    .where("decidedAt", "=", claimedAt)
    .execute()
    .catch((e) =>
      console.warn(`[mediaRequests] could not release request ${id}:`, e),
    );
}
