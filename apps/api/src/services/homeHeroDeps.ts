import { db } from "@rawkoon/api/db/kysely";
import { mapLibraryMedia } from "@rawkoon/api/routes/library/libraryHelpers";
import { loadEnabledTmdbConfig } from "@rawkoon/api/routes/medias/tmdb/tmdbRouteHelpers";
import { buildDiscoverDeck } from "@rawkoon/api/services/discover/buildDiscoverDeck";
import { TmdbProvider } from "@rawkoon/api/services/discover/tmdbProvider";
import { fetchMediaDetails } from "@rawkoon/api/utils/medias/tmdbFetcherDetails";
import { toTmdbLanguage } from "@rawkoon/api/utils/medias/tmdbFetcherCore";
import type { TitleLanguage } from "@rawkoon/shared/constants";
import type { HomeHeroDeps } from "./homeHero";

/** Rows scanned to find `limit` distinct media; one show can import many episodes. */
const ARRIVAL_SCAN_ROWS = 200;

/** The titles and files `mapLibraryMedia` reads, grouped by media id. */
async function loadMediaIncludes(mediaIds: number[]) {
  if (mediaIds.length === 0) {
    return { titles: new Map(), files: new Map() };
  }
  const [titles, files] = await Promise.all([
    db
      .selectFrom("libraryMediaTitles")
      .select(["mediaId", "language", "title"])
      .where("mediaId", "in", mediaIds)
      .execute(),
    db
      .selectFrom("mediaFiles")
      .select([
        "mediaId",
        "sizeBytes",
        "resolution",
        "videoCodec",
        "hdrFormat",
        "audioFormat",
        "durationSecs",
        "languageTags",
      ])
      .where("mediaId", "in", mediaIds)
      .execute(),
  ]);
  return {
    titles: Map.groupBy(titles, (t) => t.mediaId),
    files: Map.groupBy(files, (f) => f.mediaId),
  };
}

export function createHomeHeroDeps(
  userId: string,
  titleLanguage: TitleLanguage,
): HomeHeroDeps {
  const tmdbLanguage = toTmdbLanguage(titleLanguage);
  let tmdbConfig: ReturnType<typeof loadEnabledTmdbConfig> | undefined;
  const loadTmdbConfig = () => (tmdbConfig ??= loadEnabledTmdbConfig());

  return {
    async loadArrivals(since, limit) {
      // Same success signature downloadOutcome writes: a destination path with
      // no error and no skip (a skipped import placed nothing new).
      const rows = await db
        .selectFrom("downloadHistory as dh")
        .innerJoin("libraryMedia as m", "m.id", "dh.mediaId")
        .leftJoin("libraryEpisodes as ep", "ep.id", "dh.episodeId")
        .leftJoin("qualityProfiles as qp", "qp.id", "m.qualityProfileId")
        .selectAll("m")
        .select([
          "dh.completedAt",
          "dh.season as downloadSeason",
          "ep.season as episodeSeason",
          "ep.episode as episodeNumber",
          "qp.id as profileId",
          "qp.name as profileName",
        ])
        .where("dh.failed", "=", false)
        // An upgrade replaces a file the user already had; it isn't an arrival.
        .where("dh.isUpgrade", "=", false)
        .where("dh.completedAt", ">=", since)
        .where("dh.postProcessDestinationPath", "is not", null)
        .where("dh.postProcessError", "is", null)
        .where("dh.postProcessSkipReason", "is", null)
        .orderBy("dh.completedAt", "desc")
        .limit(ARRIVAL_SCAN_ROWS)
        .execute();

      const { titles, files } = await loadMediaIncludes([
        ...new Set(rows.map((r) => r.id)),
      ]);
      const seen = new Set<number>();
      const out = [];
      for (const row of rows) {
        const {
          completedAt,
          downloadSeason,
          episodeSeason,
          episodeNumber,
          profileId,
          profileName,
          ...mediaRow
        } = row;
        const media = {
          ...mediaRow,
          qualityProfile:
            profileId == null ? null : { id: profileId, name: profileName! },
          titles: titles.get(row.id) ?? [],
          files: files.get(row.id) ?? [],
        };
        if (!completedAt || seen.has(media.id)) continue;
        seen.add(media.id);
        const mapped = mapLibraryMedia(media, titleLanguage);
        out.push({
          libraryId: media.id,
          tmdbId: media.tmdbId,
          mediaType:
            media.type === "movie" ? ("movie" as const) : ("tv" as const),
          title: mapped.title,
          overview: mapped.overview,
          posterUrl: mapped.poster_url,
          year: mapped.year,
          overrideBackdropUrl: mapped.backdrop_url,
          arrivedAt: completedAt,
          seasonNumber: episodeSeason ?? downloadSeason,
          episodeNumber: episodeNumber ?? null,
        });
        if (out.length === limit) break;
      }
      return out;
    },

    async loadTmdbBackdrop(mediaType, tmdbId) {
      const config = await loadTmdbConfig();
      if (!config) return null;
      const details = await fetchMediaDetails(
        config.api_key,
        mediaType,
        tmdbId,
        tmdbLanguage,
      );
      return details.primary_backdrop_url;
    },

    async loadDeck(limit) {
      const config = await loadTmdbConfig();
      if (!config) return null;
      return buildDiscoverDeck({
        provider: new TmdbProvider(config.api_key),
        userId,
        language: tmdbLanguage,
        excludeTmdbIds: [],
        limit,
      });
    },
  };
}
