/**
 * Shared helpers for TMDB-sourced library data.
 * Used by libraryFromTmdb, libraryMediaAdmin, and the refresh scripts.
 */

import {
  DEFAULT_TITLE_LANGUAGE,
  type TitleLanguage,
} from "@rawkoon/shared/constants";
import { db } from "@rawkoon/api/db/kysely";
import { normalizeTmdbConfig } from "@rawkoon/api/utils/integrations/normalizers";
import { TMDB_LANGUAGE_LIBRARY_PERSISTENCE } from "@rawkoon/api/utils/medias/tmdbFetcherTypes";
import { getIntegrationConfigRecord } from "@rawkoon/api/services/integrationConfigCache";

const TMDB_BASE = "https://api.themoviedb.org/3";

/** Leading articles stripped for A-Z ordering, per stored title language. */
const SORT_ARTICLE_PATTERNS: Record<TitleLanguage, RegExp> = {
  en: /^(the|a|an)\s+/i,
  fr: /^(?:(?:le|la|les|un|une|des)\s+|l['’])/i,
};

export function sortTitleFromName(
  name: string,
  language: TitleLanguage = DEFAULT_TITLE_LANGUAGE,
): string {
  const stripped = name.replace(SORT_ARTICLE_PATTERNS[language], "").trim();
  // A title that is nothing but an article would sort as "" — keep the original.
  return stripped || name.trim();
}

export async function getLibraryTmdbApiKey(): Promise<string | null> {
  const integration = await getIntegrationConfigRecord("tmdb");
  if (!integration?.enabled) return null;
  const cfg = normalizeTmdbConfig(integration.config);
  return cfg?.api_key ?? null;
}

export async function tmdbApiFetch<T>(
  path: string,
  apiKey: string,
  params?: Record<string, string>,
): Promise<T> {
  const url = new URL(`${TMDB_BASE}/${path}`);
  url.searchParams.set("api_key", apiKey);
  if (params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  }
  const res = await fetch(url.toString(), {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`TMDB ${path} → ${res.status}`);
  return res.json() as Promise<T>;
}

/**
 * TMDB details fetch with `append_to_response=translations`, falling back to a
 * plain details fetch if that 500s. Confirmed against the live API: some
 * titles (e.g. movie 498402) 500 with an `Encoding::CompatibilityError` on
 * TMDB's own translations serializer while the same endpoint without
 * `append_to_response` returns 200 — a TMDB-side bug, not ours. Translations
 * only feed best-effort alt-language search titles, so losing them on a
 * TMDB-side failure must not block adding the item.
 */
export async function tmdbDetailsFetch<T>(
  path: string,
  apiKey: string,
  params: { language: string; append_to_response?: string },
): Promise<T> {
  try {
    return await tmdbApiFetch<T>(path, apiKey, params);
  } catch (error) {
    if (!params.append_to_response) throw error;
    console.warn(
      `[tmdb] ${path} failed with append_to_response=${params.append_to_response}, retrying without it:`,
      error,
    );
    return await tmdbApiFetch<T>(path, apiKey, { language: params.language });
  }
}

/** Full season/episode upsert for a show (matches POST /api/library show upsert). */
export async function upsertLibraryShowEpisodesFromTmdb(opts: {
  mediaId: number;
  tmdbShowId: number;
  apiKey: string;
  languageParams?: Record<string, string>;
}): Promise<void> {
  const lang = opts.languageParams ?? {
    language: TMDB_LANGUAGE_LIBRARY_PERSISTENCE,
  };
  const { mediaId, tmdbShowId, apiKey } = opts;

  // A season the show lacks starts as monitorNewSeasons says; more episodes of a known season follow it.
  const [media, known] = await Promise.all([
    db
      .selectFrom("library_media")
      .select("monitor_new_seasons as monitorNewSeasons")
      .where("id", "=", mediaId)
      .executeTakeFirst(),
    db
      .selectFrom("library_episodes")
      .select(["season", "monitored"])
      .where("media_id", "=", mediaId)
      .execute(),
  ]);
  const monitorNewSeasons = media?.monitorNewSeasons ?? true;
  const seasonMonitored = new Map<number, boolean>();
  for (const e of known) {
    seasonMonitored.set(
      e.season,
      (seasonMonitored.get(e.season) ?? false) || e.monitored,
    );
  }

  const details = await tmdbApiFetch<{
    seasons: Array<{ season_number: number; episode_count: number }>;
  }>(`tv/${tmdbShowId}`, apiKey, lang);

  const regularSeasons = details.seasons.filter((s) => s.season_number > 0);

  for (const s of regularSeasons) {
    const seasonData = await tmdbApiFetch<{
      episodes: Array<{
        id: number;
        episode_number: number;
        name: string;
        air_date: string | null;
      }>;
    }>(`tv/${tmdbShowId}/season/${s.season_number}`, apiKey, lang);

    await Promise.all(
      seasonData.episodes.map((ep) =>
        db
          .insertInto("library_episodes")
          .values({
            media_id: mediaId,
            season: s.season_number,
            episode: ep.episode_number,
            title: ep.name || null,
            air_date: ep.air_date ? new Date(ep.air_date) : null,
            tmdb_episode_id: ep.id,
            monitored:
              seasonMonitored.get(s.season_number) ?? monitorNewSeasons,
          })
          .onConflict((oc) =>
            oc.columns(["media_id", "season", "episode"]).doUpdateSet({
              title: ep.name || null,
              air_date: ep.air_date ? new Date(ep.air_date) : null,
              tmdb_episode_id: ep.id,
            }),
          )
          .execute(),
      ),
    );
  }
}

/** Past this age a title with no home release listed on TMDB is treated as out. */
const HOME_RELEASE_FALLBACK_AGE_MS = 365 * 24 * 60 * 60 * 1000;

type TmdbCountryReleases = {
  iso_3166_1: string;
  release_dates: Array<{ type: number; release_date: string }>;
};

/** Earliest valid date of `type` in the region, else the earliest in any country. */
function firstReleaseOfType(
  results: TmdbCountryReleases[],
  region: string,
  type: number,
): Date | null {
  const earliest = (entries: TmdbCountryReleases[]): Date | null => {
    let min: Date | null = null;
    for (const d of entries.flatMap((r) => r.release_dates)) {
      if (d.type !== type || !d.release_date) continue;
      const dt = new Date(d.release_date);
      if (!Number.isNaN(dt.getTime()) && (!min || dt < min)) min = dt;
    }
    return min;
  };
  // TMDB lists countries alphabetically, so the first one listed is arbitrary.
  return (
    earliest(results.filter((r) => r.iso_3166_1 === region)) ??
    earliest(results)
  );
}

/**
 * The day a movie can be grabbed: its digital release (region first), else its
 * physical one. A title whose first release is over a year old, with none still
 * ahead, is out even when TMDB lists no home release, so that first date stands in.
 */
export function pickDigitalRelease(
  results: TmdbCountryReleases[],
  region: string,
  now: Date = new Date(),
): Date | null {
  const home =
    firstReleaseOfType(results, region, 4) ??
    firstReleaseOfType(results, region, 5);
  if (home) return home;
  const releases = results
    .flatMap((r) => r.release_dates)
    .map((d) => ({ type: d.type, at: new Date(d.release_date) }))
    .filter((r) => !Number.isNaN(r.at.getTime()));
  if (releases.some((r) => r.at > now)) return null;
  // A festival premiere can come long before the film is out anywhere else.
  const wide = releases.filter((r) => r.type !== 1);
  const earliest = (wide.length > 0 ? wide : releases).reduce<Date | null>(
    (min, r) => (!min || r.at < min ? r.at : min),
    null,
  );
  return earliest &&
    now.getTime() - earliest.getTime() >= HOME_RELEASE_FALLBACK_AGE_MS
    ? earliest
    : null;
}
