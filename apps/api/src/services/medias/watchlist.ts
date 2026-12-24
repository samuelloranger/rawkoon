import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";

export async function listWatchlistItems(userId: string) {
  const rows = await db
    .selectFrom("watchlist_items")
    .selectAll()
    .where("user_id", "=", userId)
    .orderBy("added_at", "desc")
    .execute();
  return rows.map((row) => camelRow(row));
}

export async function upsertWatchlistItem(input: {
  userId: string;
  tmdbId: number;
  mediaType: string;
  title: string;
  posterUrl: string | null;
  overview: string | null;
  releaseYear: number | null;
  voteAverage: number | null;
  isMovie: boolean;
  movieDate: Date | null;
  releaseDateProvided: boolean;
}) {
  const { userId, tmdbId, mediaType, isMovie, movieDate } = input;
  // Without a provided date the conflict row is kept as it is (self-assigned), and still returned.
  const update =
    isMovie && input.releaseDateProvided
      ? { movie_release_date: movieDate, release_reminder_sent_for: null }
      : { tmdb_id: sql.ref<number>("watchlist_items.tmdb_id") };
  const row = await db
    .insertInto("watchlist_items")
    .values({
      user_id: userId,
      tmdb_id: tmdbId,
      media_type: mediaType,
      title: input.title,
      poster_url: input.posterUrl,
      overview: input.overview,
      release_year: input.releaseYear,
      vote_average: input.voteAverage,
      movie_release_date: isMovie ? movieDate : null,
      release_reminder_sent_for: null,
    })
    .onConflict((oc) =>
      oc.columns(["user_id", "tmdb_id", "media_type"]).doUpdateSet(update),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return camelRow(row);
}

export async function deleteWatchlistItems(
  userId: string,
  tmdbId: number,
  mediaType: string,
) {
  const { numDeletedRows } = await db
    .deleteFrom("watchlist_items")
    .where("user_id", "=", userId)
    .where("tmdb_id", "=", tmdbId)
    .where("media_type", "=", mediaType)
    .executeTakeFirstOrThrow();
  return { count: Number(numDeletedRows) };
}

export async function findWatchlistItemId(
  userId: string,
  tmdbId: number,
  mediaType: string,
): Promise<number | null> {
  const item = await db
    .selectFrom("watchlist_items")
    .select("id")
    .where("user_id", "=", userId)
    .where("tmdb_id", "=", tmdbId)
    .where("media_type", "=", mediaType)
    .executeTakeFirst();
  return item?.id ?? null;
}
