import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";

export type DismissalType = "movie" | "tv";

export async function dismissDiscoverTitle(
  userId: string,
  tmdbId: number,
  mediaType: DismissalType,
) {
  const row = await db
    .insertInto("discoverDismissals")
    .values({ userId, tmdbId, mediaType })
    .onConflict((oc) =>
      oc
        .columns(["userId", "tmdbId", "mediaType"])
        .doUpdateSet({ tmdbId: sql.ref("discoverDismissals.tmdbId") }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return row;
}

export async function undoDiscoverDismissal(
  userId: string,
  tmdbId: number,
  mediaType: DismissalType,
) {
  const { numDeletedRows } = await db
    .deleteFrom("discoverDismissals")
    .where("userId", "=", userId)
    .where("tmdbId", "=", tmdbId)
    .where("mediaType", "=", mediaType)
    .executeTakeFirstOrThrow();
  return { count: Number(numDeletedRows) };
}
