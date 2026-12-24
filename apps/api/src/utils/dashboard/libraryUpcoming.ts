import { db } from "@rawkoon/api/db/kysely";
import { libraryKey } from "@rawkoon/api/services/medias/tmdbLibraryLookup";
import type { DashboardUpcomingItem } from "@rawkoon/api/types/dashboardUpcoming";
import { toIsoDate } from "@rawkoon/api/utils/dashboard/tmdbUpcoming";

const TMDB_WEB_BASE_URL = "https://www.themoviedb.org";

type LibraryMediaBase = {
  id: number;
  tmdbId: number;
  title: string;
  posterUrl: string | null;
  overview: string | null;
};

const buildUpcomingId = (
  media: LibraryMediaBase,
  mediaType: "movie" | "tv",
  releaseDateIso?: string,
  episode?: { season: number; episode: number } | null,
): string => {
  if (mediaType === "movie" || !releaseDateIso) {
    return `${mediaType}-${media.tmdbId}`;
  }
  if (!episode) return `${mediaType}-${media.tmdbId}-${releaseDateIso}`;
  return `${mediaType}-${media.tmdbId}-${releaseDateIso}-s${episode.season}e${episode.episode}`;
};

const mapToItem = (
  media: LibraryMediaBase,
  mediaType: "movie" | "tv",
  releaseDateIso: string,
  episode?: { season: number; episode: number } | null,
): DashboardUpcomingItem => ({
  id: buildUpcomingId(media, mediaType, releaseDateIso, episode),
  title: media.title,
  media_type: mediaType,
  release_date: releaseDateIso,
  poster_url: media.posterUrl,
  backdrop_url: null,
  overview: media.overview,
  tmdb_url: `${TMDB_WEB_BASE_URL}/${mediaType}/${media.tmdbId}`,
  providers: [],
  library_id: media.id,
  season_number: episode?.season ?? null,
  episode_number: episode?.episode ?? null,
  vote_average: null,
});

/**
 * Episode numbers for a day that releases several episodes: the season and the
 * first-to-last range when they share a season, otherwise only the count.
 */
export const episodeSpan = (
  episodes: { season: number; episode: number }[],
): Pick<
  DashboardUpcomingItem,
  "season_number" | "episode_number" | "episode_number_end" | "episode_count"
> => {
  const seasons = new Set(episodes.map((e) => e.season));
  if (seasons.size !== 1) {
    return {
      season_number: null,
      episode_number: null,
      episode_number_end: null,
      episode_count: episodes.length,
    };
  }
  const numbers = episodes.map((e) => e.episode);
  const first = Math.min(...numbers);
  const last = Math.max(...numbers);
  return {
    season_number: episodes[0]?.season ?? null,
    episode_number: first,
    episode_number_end: last > first ? last : null,
    episode_count: episodes.length,
  };
};

/**
 * Collect upcoming TV episodes and movies from the user's library within the
 * date window. For shows, returns one entry per series (earliest upcoming
 * episode). Items bypass popularity filters — the user is already tracking them.
 */
export const collectLibraryUpcoming = async (
  fromDateIso: string,
  toDateIso: string,
): Promise<DashboardUpcomingItem[]> => {
  const fromDate = new Date(`${fromDateIso}T00:00:00.000Z`);
  const toDate = new Date(`${toDateIso}T23:59:59.999Z`);

  const [episodeRows, movies] = await Promise.all([
    db
      .selectFrom("library_episodes as ep")
      .innerJoin("library_media as m", "m.id", "ep.media_id")
      .select([
        "ep.air_date as airDate",
        "ep.season",
        "ep.episode",
        "ep.media_id as mediaId",
        "m.tmdb_id as tmdbId",
        "m.title",
        "m.poster_url as posterUrl",
        "m.overview",
      ])
      .where("ep.air_date", ">=", fromDate)
      .where("ep.air_date", "<=", toDate)
      .where("ep.monitored", "=", true)
      .where("m.type", "=", "show")
      .where("m.monitored", "=", true)
      .orderBy("ep.air_date", "asc")
      .execute(),
    db
      .selectFrom("library_media")
      .select([
        "tmdb_id as tmdbId",
        "id",
        "title",
        "poster_url as posterUrl",
        "overview",
        "digital_release_date as digitalReleaseDate",
      ])
      .where("type", "=", "movie")
      .where("monitored", "=", true)
      .where("digital_release_date", ">=", fromDate)
      .where("digital_release_date", "<=", toDate)
      .execute(),
  ]);
  const episodes = episodeRows.map(
    ({ airDate, season, episode, mediaId, ...media }) => ({
      airDate,
      season,
      episode,
      mediaId,
      media: { ...media, id: mediaId },
    }),
  );

  const byMediaDate = new Map<
    string,
    {
      item: DashboardUpcomingItem;
      episodes: { season: number; episode: number }[];
    }
  >();
  for (const ep of episodes) {
    if (!ep.airDate) continue;
    const releaseDateIso = toIsoDate(ep.airDate);
    const groupKey = `${ep.mediaId}:${releaseDateIso}`;
    const existing = byMediaDate.get(groupKey);
    if (existing) {
      existing.episodes.push({ season: ep.season, episode: ep.episode });
      existing.item.id = buildUpcomingId(ep.media, "tv", releaseDateIso, null);
      Object.assign(existing.item, episodeSpan(existing.episodes));
      continue;
    }

    byMediaDate.set(groupKey, {
      item: mapToItem(ep.media, "tv", releaseDateIso, {
        season: ep.season,
        episode: ep.episode,
      }),
      episodes: [{ season: ep.season, episode: ep.episode }],
    });
  }

  const movieItems = movies
    .filter((m) => m.digitalReleaseDate)
    .map((m) => mapToItem(m, "movie", toIsoDate(m.digitalReleaseDate!)));

  return [
    ...Array.from(byMediaDate.values(), ({ item }) => item),
    ...movieItems,
  ];
};

/**
 * Merge upcoming items, preferring `base` on id collision. Use to add library
 * entries on top of a popularity-filtered TMDB list without clobbering TMDB
 * enrichment (providers, backdrops). A show-level TMDB entry (`tv-<id>`) is
 * dropped when the additions hold episode entries for the same show.
 */
export const mergeUpcomingById = (
  base: DashboardUpcomingItem[],
  additions: DashboardUpcomingItem[],
): DashboardUpcomingItem[] => {
  const showId = (id: string) => id.split("-", 2).join("-");
  const showsWithEpisodes = new Set(
    additions
      .filter((item) => item.media_type === "tv" && item.id !== showId(item.id))
      .map((item) => showId(item.id)),
  );
  // TMDB discover can list one title on two pages, so base is de-duplicated too.
  const seen = new Set<string>();
  const merged: DashboardUpcomingItem[] = [];
  for (const item of base) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (item.media_type === "tv" && showsWithEpisodes.has(item.id)) continue;
    merged.push(item);
  }
  for (const item of additions) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
};

export const attachLibraryIds = async (
  items: DashboardUpcomingItem[],
): Promise<DashboardUpcomingItem[]> => {
  const tmdbIds = [
    ...new Set(
      items
        .map((item) => {
          const [source, numericPart] = item.id.split("-", 2);
          if (source !== "movie" && source !== "tv") return null;
          const id = numericPart ? parseInt(numericPart, 10) : Number.NaN;
          return Number.isFinite(id) && id > 0 ? id : null;
        })
        .filter((id): id is number => id != null),
    ),
  ];

  if (tmdbIds.length === 0) return items;

  const libraryRows = await db
    .selectFrom("library_media")
    .select(["id", "tmdb_id as tmdbId", "type"])
    .where("tmdb_id", "in", tmdbIds)
    .execute();
  const libraryIdByKey = new Map(
    libraryRows.map((row) => [
      libraryKey(row.tmdbId, row.type === "movie" ? "movie" : "show"),
      row.id,
    ]),
  );

  return items.map((item) => {
    if (item.library_id != null) return item;
    const [source, numericPart] = item.id.split("-", 2);
    if (source !== "movie" && source !== "tv") return item;
    const tmdbId = numericPart ? parseInt(numericPart, 10) : Number.NaN;
    const libraryId = Number.isFinite(tmdbId)
      ? (libraryIdByKey.get(libraryKey(tmdbId, source)) ?? null)
      : null;
    return libraryId == null ? item : { ...item, library_id: libraryId };
  });
};
