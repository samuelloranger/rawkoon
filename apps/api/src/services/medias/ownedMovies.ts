import { db } from "@rawkoon/api/db/client";

/** Capped so TMDB details inspection doesn't rate-limit or time out on large libraries. */
const RECENT_MOVIES_LIMIT = 100;

export async function listOwnedMovieTmdbIds(): Promise<Set<number>> {
  const rows = await db.orm.public.LibraryMedia.where({ type: "movie" })
    .select("tmdbId")
    .all();
  return new Set(rows.map((m) => m.tmdbId));
}

export async function listRecentMovieTmdbIds(): Promise<number[]> {
  const rows = await db.orm.public.LibraryMedia.where({ type: "movie" })
    .select("tmdbId")
    .orderBy((m) => m.addedAt.desc())
    .limit(RECENT_MOVIES_LIMIT)
    .all();
  return rows.map((m) => m.tmdbId);
}
