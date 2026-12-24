import { jsonArrayFrom } from "kysely/helpers/postgres";
import { db } from "@rawkoon/api/db/kysely";
import {
  type DelaySettings,
  delaySettingsOf,
} from "@rawkoon/api/services/grab/grabDelay";
import type { AssignedCustomFormat } from "@rawkoon/api/utils/medias/customFormatTypes";
import type { QualityProfileScoreInput } from "@rawkoon/api/utils/medias/releaseScorer";

/** Ids or slugs of the indexers the poll reads; empty when the integration is off. */
export async function rssIndexerIds(integration: string): Promise<string[]> {
  const row = await db
    .selectFrom("integrations")
    .select("config")
    .where("type", "=", integration)
    .where("enabled", "=", true)
    .executeTakeFirst();
  const config = row?.config as { rss_indexers?: unknown } | null | undefined;
  return Array.isArray(config?.rss_indexers)
    ? config.rss_indexers.filter((v): v is string => typeof v === "string")
    : [];
}

export function wantedMovies(releasedBy: Date) {
  return db
    .selectFrom("library_media as m")
    .select([
      "m.id",
      "m.title",
      "m.search_title as searchTitle",
      "m.original_title as originalTitle",
      "m.year",
      "m.digital_release_date as digitalReleaseDate",
      "m.quality_profile_id as qualityProfileId",
    ])
    .where("m.type", "=", "movie")
    .where("m.status", "=", "wanted")
    .where("m.monitored", "=", true)
    .where("m.digital_release_date", "<=", releasedBy)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("media_files as f")
            .select("f.id")
            .whereRef("f.media_id", "=", "m.id"),
        ),
      ),
    )
    .orderBy("m.id")
    .execute();
}

/** `seasonComplete`: every monitored episode of the season is wanted, so a pack fits. */
export function wantedEpisodes(airedBy: Date) {
  return db
    .with("wanted", (cte) =>
      cte
        .selectFrom("library_episodes as e")
        .innerJoin("library_media as m", "m.id", "e.media_id")
        .select((eb) => [
          "e.id",
          "e.media_id as mediaId",
          "e.season",
          "e.episode",
          "m.title",
          "m.search_title as searchTitle",
          "m.original_title as originalTitle",
          "m.quality_profile_id as qualityProfileId",
          eb.fn
            .countAll()
            .over((over) => over.partitionBy(["e.media_id", "e.season"]))
            .as("wantedInSeason"),
        ])
        .where("e.status", "=", "wanted")
        .where("e.monitored", "=", true)
        .where("e.air_date", "<=", airedBy)
        .where("m.type", "=", "show")
        .where("m.monitored", "=", true)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom("media_files as f")
                .select("f.id")
                .whereRef("f.episode_id", "=", "e.id"),
            ),
          ),
        ),
    )
    .selectFrom("wanted as w")
    .select([
      "w.id",
      "w.mediaId",
      "w.season",
      "w.episode",
      "w.title",
      "w.searchTitle",
      "w.originalTitle",
      "w.qualityProfileId",
    ])
    .select((eb) =>
      eb(
        "w.wantedInSeason",
        "=",
        eb
          .selectFrom("library_episodes as a")
          .select((a) => a.fn.countAll().as("n"))
          .whereRef("a.media_id", "=", "w.mediaId")
          .whereRef("a.season", "=", "w.season")
          .where("a.monitored", "=", true),
      ).as("seasonComplete"),
    )
    .orderBy("w.id")
    .execute();
}

export type GrabProfile = {
  scoring: QualityProfileScoreInput;
  delay: DelaySettings;
};

export async function grabProfiles(
  ids: number[],
): Promise<Map<number, GrabProfile>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .selectFrom("quality_profiles as p")
    .selectAll("p")
    .select((eb) =>
      jsonArrayFrom(
        eb
          .selectFrom("quality_profile_custom_formats as l")
          .innerJoin("custom_formats as f", "f.id", "l.custom_format_id")
          .select([
            "f.name",
            "f.conditions",
            "l.score",
            "l.required",
            "l.forbidden",
          ])
          .whereRef("l.quality_profile_id", "=", "p.id")
          .orderBy("l.id"),
      ).as("formats"),
    )
    .where("p.id", "in", ids)
    .execute();

  return new Map(
    rows.map((p) => [
      p.id,
      {
        scoring: {
          minResolution: p.min_resolution,
          cutoffResolution: p.cutoff_resolution,
          preferredSources: p.preferred_sources ?? [],
          preferredCodecs: p.preferred_codecs ?? [],
          preferredLanguages: p.preferred_languages ?? [],
          prioritizedTrackers: p.prioritized_trackers ?? [],
          preferTrackerOverQuality: p.prefer_tracker_over_quality,
          maxSizeGb: p.max_size_gb,
          requireHdr: p.require_hdr,
          preferHdr: p.prefer_hdr,
          minSeeders: p.min_seeders,
          // Validated when saved.
          customFormats: p.formats as unknown as AssignedCustomFormat[],
        },
        delay: delaySettingsOf({
          grabDelayMinutes: p.grab_delay_minutes,
          bypassDelayIfCutoffMet: p.bypass_delay_if_cutoff_met,
        }),
      },
    ]),
  );
}
