import { db } from "@rawkoon/api/db/kysely";

/** Newest blocklist entries returned to the admin blocklist screen. */
const BLOCKLIST_LIMIT = 500;

export type BlocklistSource = "auto" | "manual";

export async function listBlocklistEntries(
  source: BlocklistSource | undefined,
) {
  const rows = await db
    .selectFrom("grabBlocklist")
    .selectAll()
    .$if(source === "auto", (q) => q.where("kind", "is not", null))
    .$if(source === "manual", (q) => q.where("kind", "is", null))
    .orderBy("blockedAt", "desc")
    .limit(BLOCKLIST_LIMIT)
    .execute();
  return rows;
}

export async function createBlocklistEntry(input: {
  releaseTitle: string;
  torrentHash?: string;
  indexer?: string;
  mediaId?: number;
  episodeId?: number;
  reason?: string;
}) {
  const row = await db
    .insertInto("grabBlocklist")
    .values({
      releaseTitle: input.releaseTitle,
      torrentHash: input.torrentHash ?? null,
      indexer: input.indexer ?? null,
      mediaId: input.mediaId ?? null,
      episodeId: input.episodeId ?? null,
      reason: input.reason ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return row;
}

/** Returns false when no entry has that id. */
export async function deleteBlocklistEntry(id: number): Promise<boolean> {
  const existing = await db
    .selectFrom("grabBlocklist")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!existing) return false;
  await db
    .deleteFrom("grabBlocklist")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return true;
}
