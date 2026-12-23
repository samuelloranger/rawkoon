import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import type { Models, Shape } from "@rawkoon/api/db/types";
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

export type LibraryMediaWithProfile = Shape<
  Models.public_LibraryMedia,
  { qualityProfile: { "+": "id" | "name" } }
>;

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
  const row = await db.orm.public.QualityProfile.whereUnique({
    id: qualityProfileId,
  })
    .select("preferredSearchLanguage")
    .first();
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
}): Promise<NonNullable<LibraryMediaWithProfile>> {
  const key = await getLibraryTmdbApiKey();
  if (!key) throw new Error("TMDB is not configured");

  const mediaSettings = await db.orm.public.MediaSettings.whereUnique({
    id: 1,
  }).first();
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

    const existingMovie = await db.orm.public.LibraryMedia.where({
      tmdbId: tmdb_id,
      type: "movie",
    })
      .select("overrides")
      .first();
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

    const movie = await db.orm.public.LibraryMedia.include(
      "qualityProfile",
      (q) => q.select("id", "name"),
    ).upsert({
      conflictOn: ["tmdbId", "type"],
      create: {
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
        digitalReleaseCheckedAt: new Date(),
        ...searchFields,
        ...(qualityProfileId != null ? { qualityProfileId } : {}),
      },
      update: {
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
        digitalReleaseCheckedAt: new Date(),
      },
    });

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

  const existingShow = await db.orm.public.LibraryMedia.where({
    tmdbId: tmdb_id,
    type: "show",
  })
    .select("overrides")
    .first();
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

  const media = await db.orm.public.LibraryMedia.include(
    "qualityProfile",
    (q) => q.select("id", "name"),
  ).upsert({
    conflictOn: ["tmdbId", "type"],
    create: {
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
    },
    update: {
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
    },
  });

  await db.execute(
    db.raw.sql`
    UPDATE "library_media"
    SET "tmdb_status_refreshed_at" = NOW()
    WHERE "id" = ${media.id}
      AND "type" = 'show'
  `
      .affectedCount()
      .build(),
  );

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
