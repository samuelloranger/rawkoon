import { db } from "@rawkoon/api/db/client";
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
  const entries = await db.orm.public.LibraryMedia.where((m) =>
    m.tmdbId.in(items.map((i) => i.tmdb_id)),
  )
    .select("tmdbId", "type", "id", "status", "tmdbStatus")
    .all();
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
  const libraryAllEntries = await db.orm.public.LibraryMedia.select(
    "tmdbId",
    "id",
    "type",
    "status",
    "tmdbStatus",
  ).all();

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
  const show = await db.orm.public.LibraryMedia.where({ tmdbId, type: "show" })
    .include("episodes", (e) =>
      e.where({ status: "downloaded" }).select("season", "episode"),
    )
    .first();
  if (!show) return { in_library: false, downloaded: [] };
  return {
    in_library: true,
    downloaded: show.episodes.map((e) => ({
      season_number: e.season,
      episode_number: e.episode,
    })),
  };
}
