import type { Prisma } from "@prisma/client";
import { sql } from "kysely";
import { jsonObjectFrom } from "kysely/helpers/postgres";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow, toColumns } from "@rawkoon/api/db/rows";
import { resolveDefaultQualityProfileId } from "@rawkoon/api/lib/defaultQualityProfile";
import { TMDB_LANGUAGE_LIBRARY_PERSISTENCE } from "@rawkoon/api/utils/medias/tmdbFetcherTypes";
import {
  getLibraryTmdbApiKey,
  pickDigitalRelease,
  sortTitleFromName,
  tmdbApiFetch,
  tmdbDetailsFetch,
  upsertLibraryShowEpisodesFromTmdb,
} from "@rawkoon/api/utils/medias/libraryHelpers";
import { extractTitleTranslations } from "@rawkoon/api/utils/medias/tmdbFetcherDetails";
import { resolvePreferredSearchTitle } from "@rawkoon/api/utils/medias/resolveSearchTitles";
import {
  applySeasonChoice,
  type ResolvedSeasonChoice,
} from "@rawkoon/api/services/library/seasonMonitoring";
import { writeLocalizedTitles } from "@rawkoon/api/services/localizedTitleSync";
import { DEFAULT_TMDB_REGION } from "@rawkoon/api/utils/medias/tmdbRegion";
import { toStringOrNull } from "@rawkoon/api/utils/medias/mappers";

const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/w342";

export const libraryMediaInclude = {
  qualityProfile: { select: { id: true, name: true } },
} as const;

export type LibraryMediaWithProfile = Prisma.LibraryMediaGetPayload<{
  include: typeof libraryMediaInclude;
}>;

/** Kysely sibling of `libraryMediaInclude`: the row in camelCase, with its profile (or null). */
export async function findLibraryMediaWithProfile(id: number) {
  const row = await db
    .selectFrom("library_media")
    .selectAll()
    .select((eb) => [
      jsonObjectFrom(
        eb
          .selectFrom("quality_profiles as p")
          .select(["p.id", "p.name"])
          .whereRef("p.id", "=", "library_media.quality_profile_id"),
      ).as("qualityProfile"),
    ])
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? camelRow(row) : null;
}

type LibraryMediaRecord = NonNullable<
  Awaited<ReturnType<typeof findLibraryMediaWithProfile>>
>;

async function mustFindLibraryMedia(id: number): Promise<LibraryMediaRecord> {
  const row = await findLibraryMediaWithProfile(id);
  if (!row) throw new Error(`library_media ${id} is missing after an upsert`);
  return row;
}

type SearchTitleFields = {
  originalTitle: string | null;
  originalLanguage: string | null;
  searchTitle: string | null;
  searchTitleLanguage: string | null;
};

async function loadPreferredSearchLanguage(
  qualityProfileId: number | null,
): Promise<string | null> {
  if (qualityProfileId == null) return null;
  const row = await db
    .selectFrom("quality_profiles")
    .select("preferred_search_language as preferredSearchLanguage")
    .where("id", "=", qualityProfileId)
    .executeTakeFirst();
  return row?.preferredSearchLanguage ?? null;
}

/**
 * Resolve create-only search title fields from TMDB details.
 * On failure returns nulls so the library add still succeeds (legacy path).
 */
function buildSearchTitleFields(opts: {
  englishTitle: string;
  preferredLanguage: string | null;
  originalTitle: string | null;
  originalLanguage: string | null;
  translationsRaw: unknown;
  mediaType: "movie" | "tv";
}): SearchTitleFields {
  try {
    const translations = extractTitleTranslations(
      opts.translationsRaw,
      opts.mediaType,
    );
    const preferred = resolvePreferredSearchTitle({
      englishTitle: opts.englishTitle,
      preferredLanguage: opts.preferredLanguage ?? "en",
      originalTitle: opts.originalTitle,
      originalLanguage: opts.originalLanguage,
      translations,
    });
    return {
      originalTitle: opts.originalTitle,
      originalLanguage: opts.originalLanguage,
      searchTitle: preferred.title,
      searchTitleLanguage: preferred.language,
    };
  } catch (e) {
    console.warn("[libraryFromTmdb] Failed to resolve search titles:", e);
    return {
      originalTitle: opts.originalTitle,
      originalLanguage: opts.originalLanguage,
      searchTitle: null,
      searchTitleLanguage: null,
    };
  }
}

/**
 * Upsert library media from TMDB (shared by POST /api/library and dashboard flows).
 * Titles, overviews, and episode names are always fetched in English for stable DB storage.
 */
export async function addOrUpdateLibraryFromTmdb(opts: {
  tmdb_id: number;
  type: "movie" | "show";
  region?: string;
  /** When set, used for search-title default and assigned on create. */
  qualityProfileId?: number | null;
  /** Shows only: which episodes a newly created row monitors; an existing row keeps its monitoring. */
  seasonChoice?: ResolvedSeasonChoice;
}): Promise<LibraryMediaRecord> {
  const key = await getLibraryTmdbApiKey();
  if (!key) throw new Error("TMDB is not configured");

  const mediaSettings = await db
    .selectFrom("media_settings")
    .select([
      "default_movie_quality_profile_id as defaultMovieQualityProfileId",
      "default_show_quality_profile_id as defaultShowQualityProfileId",
    ])
    .where("id", "=", 1)
    .executeTakeFirst();
  const qualityProfileId =
    opts.qualityProfileId !== undefined
      ? opts.qualityProfileId
      : resolveDefaultQualityProfileId(opts.type, mediaSettings);
  const preferredSearchLanguage =
    await loadPreferredSearchLanguage(qualityProfileId);

  const { tmdb_id, type } = opts;
  const region = opts.region ?? DEFAULT_TMDB_REGION;
  const lang = {
    language: TMDB_LANGUAGE_LIBRARY_PERSISTENCE,
    append_to_response: "translations",
  };

  if (type === "movie") {
    const [details, releaseDatesData] = await Promise.all([
      tmdbDetailsFetch<{
        title: string;
        release_date: string;
        poster_path: string | null;
        overview: string;
        original_title?: string | null;
        original_language?: string | null;
        translations?: unknown;
      }>(`movie/${tmdb_id}`, key, lang),
      tmdbApiFetch<{
        results: Array<{
          iso_3166_1: string;
          release_dates: Array<{ type: number; release_date: string }>;
        }>;
      }>(`movie/${tmdb_id}/release_dates`, key, {
        language: TMDB_LANGUAGE_LIBRARY_PERSISTENCE,
      }),
    ]);

    const year = details.release_date
      ? parseInt(details.release_date.slice(0, 4), 10)
      : null;
    const posterUrl = details.poster_path
      ? `${TMDB_IMAGE_BASE}${details.poster_path}`
      : null;

    const existingMovie = await db
      .selectFrom("library_media")
      .select("overrides")
      .where("tmdb_id", "=", tmdb_id)
      .where("type", "=", "movie")
      .executeTakeFirst();
    const movieOv = (existingMovie?.overrides ?? {}) as Record<string, unknown>;
    const movieLocked = (field: string) => field in movieOv;

    const searchFields = buildSearchTitleFields({
      englishTitle: details.title,
      preferredLanguage: preferredSearchLanguage,
      originalTitle: toStringOrNull(details.original_title),
      originalLanguage: toStringOrNull(details.original_language),
      translationsRaw: details.translations,
      mediaType: "movie",
    });

    const now = new Date();
    const { id: movieId } = await db
      .insertInto("library_media")
      .values(
        toColumns({
          tmdbId: tmdb_id,
          type: "movie",
          title: details.title,
          sortTitle: sortTitleFromName(details.title),
          year,
          status: "wanted",
          posterUrl,
          overview: details.overview || null,
          digitalReleaseDate: pickDigitalRelease(
            releaseDatesData.results,
            region,
          ),
          digitalReleaseCheckedAt: now,
          ...searchFields,
          ...(qualityProfileId != null ? { qualityProfileId } : {}),
          updatedAt: now,
        }),
      )
      .onConflict((oc) =>
        oc.columns(["tmdb_id", "type"]).doUpdateSet(
          toColumns({
            ...(!movieLocked("title") ? { title: details.title } : {}),
            ...(!movieLocked("sort_title")
              ? { sortTitle: sortTitleFromName(details.title) }
              : {}),
            ...(!movieLocked("year") ? { year } : {}),
            ...(!movieLocked("poster_url") ? { posterUrl } : {}),
            ...(!movieLocked("overview")
              ? { overview: details.overview || null }
              : {}),
            digitalReleaseDate: pickDigitalRelease(
              releaseDatesData.results,
              region,
            ),
            digitalReleaseCheckedAt: now,
            updated_at: now,
          }),
        ),
      )
      .returning("id")
      .executeTakeFirstOrThrow();
    const movie = await mustFindLibraryMedia(movieId);

    await writeLocalizedTitles(movie.id, {
      englishTitle: details.title,
      originalTitle: toStringOrNull(details.original_title),
      originalLanguage: toStringOrNull(details.original_language),
      translations: extractTitleTranslations(details.translations, "movie"),
    });

    return movie;
  }

  const details = await tmdbDetailsFetch<{
    name: string;
    first_air_date: string;
    poster_path: string | null;
    overview: string;
    status: string | null;
    seasons: Array<{ season_number: number; episode_count: number }>;
    original_name?: string | null;
    original_title?: string | null;
    original_language?: string | null;
    translations?: unknown;
  }>(`tv/${tmdb_id}`, key, lang);

  const year = details.first_air_date
    ? parseInt(details.first_air_date.slice(0, 4), 10)
    : null;
  const posterUrl = details.poster_path
    ? `${TMDB_IMAGE_BASE}${details.poster_path}`
    : null;

  const existingShow = await db
    .selectFrom("library_media")
    .select("overrides")
    .where("tmdb_id", "=", tmdb_id)
    .where("type", "=", "show")
    .executeTakeFirst();
  const showCreated = !existingShow;
  const showOv = (existingShow?.overrides ?? {}) as Record<string, unknown>;
  const showLocked = (field: string) => field in showOv;

  const searchFields = buildSearchTitleFields({
    englishTitle: details.name,
    preferredLanguage: preferredSearchLanguage,
    originalTitle: toStringOrNull(
      details.original_name ?? details.original_title,
    ),
    originalLanguage: toStringOrNull(details.original_language),
    translationsRaw: details.translations,
    mediaType: "tv",
  });

  const showNow = new Date();
  const { id: showId } = await db
    .insertInto("library_media")
    .values(
      toColumns({
        tmdbId: tmdb_id,
        type: "show",
        title: details.name,
        sortTitle: sortTitleFromName(details.name),
        year,
        status: "wanted",
        tmdbStatus: details.status ?? null,
        posterUrl,
        overview: details.overview || null,
        ...searchFields,
        ...(qualityProfileId != null ? { qualityProfileId } : {}),
        ...(opts.seasonChoice
          ? { monitorNewSeasons: opts.seasonChoice.monitorNewSeasons }
          : {}),
        updatedAt: showNow,
      }),
    )
    .onConflict((oc) =>
      oc.columns(["tmdb_id", "type"]).doUpdateSet(
        toColumns({
          ...(!showLocked("title") ? { title: details.name } : {}),
          ...(!showLocked("sort_title")
            ? { sortTitle: sortTitleFromName(details.name) }
            : {}),
          ...(!showLocked("year") ? { year } : {}),
          tmdbStatus: details.status ?? null,
          ...(!showLocked("poster_url") ? { posterUrl } : {}),
          ...(!showLocked("overview")
            ? { overview: details.overview || null }
            : {}),
          updated_at: showNow,
        }),
      ),
    )
    .returning("id")
    .executeTakeFirstOrThrow();
  const media = await mustFindLibraryMedia(showId);

  await sql`
    UPDATE "library_media"
    SET "tmdb_status_refreshed_at" = NOW()
    WHERE "id" = ${media.id}
      AND "type" = 'show'
  `.execute(db);

  await upsertLibraryShowEpisodesFromTmdb({
    mediaId: media.id,
    tmdbShowId: tmdb_id,
    apiKey: key,
    languageParams: { language: TMDB_LANGUAGE_LIBRARY_PERSISTENCE },
  });

  if (showCreated && opts.seasonChoice) {
    await applySeasonChoice(media.id, opts.seasonChoice.choice);
  }

  await writeLocalizedTitles(media.id, {
    englishTitle: details.name,
    originalTitle: toStringOrNull(
      details.original_name ?? details.original_title,
    ),
    originalLanguage: toStringOrNull(details.original_language),
    translations: extractTitleTranslations(details.translations, "tv"),
  });

  return media;
}
