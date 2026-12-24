import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";

export type DismissalType = "movie" | "tv";

export async function dismissDiscoverTitle(
  userId: string,
  tmdbId: number,
  mediaType: DismissalType,
) {
  const row = await db
    .insertInto("discover_dismissals")
    .values({ user_id: userId, tmdb_id: tmdbId, media_type: mediaType })
    .onConflict((oc) =>
      oc
        .columns(["user_id", "tmdb_id", "media_type"])
        .doUpdateSet({ tmdb_id: sql.ref("discover_dismissals.tmdb_id") }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return camelRow(row);
}

export async function undoDiscoverDismissal(
  userId: string,
  tmdbId: number,
  mediaType: DismissalType,
) {
  const { numDeletedRows } = await db
    .deleteFrom("discover_dismissals")
    .where("user_id", "=", userId)
    .where("tmdb_id", "=", tmdbId)
    .where("media_type", "=", mediaType)
    .executeTakeFirstOrThrow();
  return { count: Number(numDeletedRows) };
}
