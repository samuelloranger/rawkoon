import { db } from "@rawkoon/api/db/kysely";
import { airingStateOf } from "@rawkoon/api/utils/medias/libraryAiring";
import type { AiringState } from "@rawkoon/shared/types";

export type LibraryEntry = {
  id: number;
  status: string;
  airingState: AiringState | null;
};

/** Map key for a library title; a movie and a show can share a TMDB id. */
export const libraryKey = (
  tmdbId: number,
  mediaType: "movie" | "show" | "tv",
): string => `${mediaType === "movie" ? "movie" : "show"}:${tmdbId}`;

export async function libraryEntriesForTmdbItems(
  items: { tmdb_id: number; media_type: "movie" | "tv" }[],
): Promise<Map<string, LibraryEntry>> {
  if (items.length === 0) return new Map();
  const entries = await db
    .selectFrom("library_media")
    .select([
      "tmdb_id as tmdbId",
      "type",
      "id",
      "status",
      "tmdb_status as tmdbStatus",
    ])
    .where(
      "tmdb_id",
      "in",
      items.map((i) => i.tmdb_id),
    )
    .execute();
  return new Map(
    entries.map((e) => [
      libraryKey(e.tmdbId, e.type === "movie" ? "movie" : "show"),
      { id: e.id, status: e.status, airingState: airingStateOf(e) },
    ]),
  );
}

export async function loadAllLibraryTmdbIds(): Promise<{
  libraryByKey: Map<string, LibraryEntry>;
  allTmdbIds: Set<number>;
  movieTmdbIds: number[];
  showTmdbIds: number[];
}> {
  const libraryAllEntries = await db
    .selectFrom("library_media")
    .select([
      "tmdb_id as tmdbId",
      "id",
      "type",
      "status",
      "tmdb_status as tmdbStatus",
    ])
    .execute();

  return {
    libraryByKey: new Map(
      libraryAllEntries.map((e) => [
        libraryKey(e.tmdbId, e.type === "movie" ? "movie" : "show"),
        { id: e.id, status: e.status, airingState: airingStateOf(e) },
      ]),
    ),
    allTmdbIds: new Set(libraryAllEntries.map((e) => e.tmdbId)),
    movieTmdbIds: libraryAllEntries
      .filter((e) => e.type === "movie")
      .map((e) => e.tmdbId),
    showTmdbIds: libraryAllEntries
      .filter((e) => e.type === "show")
      .map((e) => e.tmdbId),
  };
}

export async function fetchModalLibraryEpisodes(
  mediaType: "movie" | "tv",
  tmdbId: number,
) {
  if (mediaType !== "tv") return null;
  const show = await db
    .selectFrom("library_media")
    .select("id")
    .where("tmdb_id", "=", tmdbId)
    .where("type", "=", "show")
    .limit(1)
    .executeTakeFirst();
  if (!show) return { in_library: false, downloaded: [] };
  const episodes = await db
    .selectFrom("library_episodes")
    .select(["season", "episode"])
    .where("media_id", "=", show.id)
    .where("status", "=", "downloaded")
    .execute();
  return {
    in_library: true,
    downloaded: episodes.map((e) => ({
      season_number: e.season,
      episode_number: e.episode,
    })),
  };
}
