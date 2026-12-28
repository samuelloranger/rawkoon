import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";

/** Newest blocklist entries returned to the admin blocklist screen. */
const BLOCKLIST_LIMIT = 500;

export type BlocklistSource = "auto" | "manual";

export async function listBlocklistEntries(
  source: BlocklistSource | undefined,
) {
  const rows = await db
    .selectFrom("grab_blocklist")
    .selectAll()
    .$if(source === "auto", (q) => q.where("kind", "is not", null))
    .$if(source === "manual", (q) => q.where("kind", "is", null))
    .orderBy("blocked_at", "desc")
    .limit(BLOCKLIST_LIMIT)
    .execute();
  return rows.map((row) => camelRow(row));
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
    .insertInto("grab_blocklist")
    .values({
      release_title: input.releaseTitle,
      torrent_hash: input.torrentHash ?? null,
      indexer: input.indexer ?? null,
      media_id: input.mediaId ?? null,
      episode_id: input.episodeId ?? null,
      reason: input.reason ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return camelRow(row);
}

/** Returns false when no entry has that id. */
export async function deleteBlocklistEntry(id: number): Promise<boolean> {
  const existing = await db
    .selectFrom("grab_blocklist")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!existing) return false;
  await db
    .deleteFrom("grab_blocklist")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return true;
}
