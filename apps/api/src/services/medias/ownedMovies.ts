import { db } from "@rawkoon/api/db/kysely";

/** Capped so TMDB details inspection doesn't rate-limit or time out on large libraries. */
const RECENT_MOVIES_LIMIT = 100;

export async function listOwnedMovieTmdbIds(): Promise<Set<number>> {
  const rows = await db
    .selectFrom("library_media")
    .select("tmdb_id as tmdbId")
    .where("type", "=", "movie")
    .execute();
  return new Set(rows.map((m) => m.tmdbId));
}

export async function listRecentMovieTmdbIds(): Promise<number[]> {
  const rows = await db
    .selectFrom("library_media")
    .select("tmdb_id as tmdbId")
    .where("type", "=", "movie")
    .orderBy("added_at", "desc")
    .limit(RECENT_MOVIES_LIMIT)
    .execute();
  return rows.map((m) => m.tmdbId);
}
