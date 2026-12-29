import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";

export async function listWatchlistItems(userId: string) {
  const rows = await db
    .selectFrom("watchlistItems")
    .selectAll()
    .where("userId", "=", userId)
    .orderBy("addedAt", "desc")
    .execute();
  return rows;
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
      ? { movieReleaseDate: movieDate, releaseReminderSentFor: null }
      : { tmdbId: sql.ref<number>("watchlistItems.tmdbId") };
  const row = await db
    .insertInto("watchlistItems")
    .values({
      userId,
      tmdbId,
      mediaType,
      title: input.title,
      posterUrl: input.posterUrl,
      overview: input.overview,
      releaseYear: input.releaseYear,
      voteAverage: input.voteAverage,
      movieReleaseDate: isMovie ? movieDate : null,
      releaseReminderSentFor: null,
    })
    .onConflict((oc) =>
      oc.columns(["userId", "tmdbId", "mediaType"]).doUpdateSet(update),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return row;
}

export async function deleteWatchlistItems(
  userId: string,
  tmdbId: number,
  mediaType: string,
) {
  const { numDeletedRows } = await db
    .deleteFrom("watchlistItems")
    .where("userId", "=", userId)
    .where("tmdbId", "=", tmdbId)
    .where("mediaType", "=", mediaType)
    .executeTakeFirstOrThrow();
  return { count: Number(numDeletedRows) };
}

export async function findWatchlistItemId(
  userId: string,
  tmdbId: number,
  mediaType: string,
): Promise<number | null> {
  const item = await db
    .selectFrom("watchlistItems")
    .select("id")
    .where("userId", "=", userId)
    .where("tmdbId", "=", tmdbId)
    .where("mediaType", "=", mediaType)
    .executeTakeFirst();
  return item?.id ?? null;
}
