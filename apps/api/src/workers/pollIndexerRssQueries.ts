import { jsonArrayFrom } from "@rawkoon/api/db/nested";
import { db } from "@rawkoon/api/db/kysely";
import {
  type DelaySettings,
  delaySettingsOf,
} from "@rawkoon/api/services/grab/grabDelay";
import { parseFormatConditions } from "@rawkoon/api/utils/medias/customFormatValidation";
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
    .selectFrom("libraryMedia as m")
    .select([
      "m.id",
      "m.title",
      "m.searchTitle",
      "m.originalTitle",
      "m.year",
      "m.digitalReleaseDate",
      "m.qualityProfileId",
    ])
    .where("m.type", "=", "movie")
    .where("m.status", "=", "wanted")
    .where("m.monitored", "=", true)
    .where("m.digitalReleaseDate", "<=", releasedBy)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("mediaFiles as f")
            .select("f.id")
            .whereRef("f.mediaId", "=", "m.id"),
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
        .selectFrom("libraryEpisodes as e")
        .innerJoin("libraryMedia as m", "m.id", "e.mediaId")
        .select((eb) => [
          "e.id",
          "e.mediaId",
          "e.season",
          "e.episode",
          "m.title",
          "m.searchTitle",
          "m.originalTitle",
          "m.qualityProfileId",
          eb.fn
            .countAll()
            .over((over) => over.partitionBy(["e.mediaId", "e.season"]))
            .as("wantedInSeason"),
        ])
        .where("e.status", "=", "wanted")
        .where("e.monitored", "=", true)
        .where("e.airDate", "<=", airedBy)
        .where("m.type", "=", "show")
        .where("m.monitored", "=", true)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom("mediaFiles as f")
                .select("f.id")
                .whereRef("f.episodeId", "=", "e.id"),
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
          .selectFrom("libraryEpisodes as a")
          .select((a) => a.fn.countAll().as("n"))
          .whereRef("a.mediaId", "=", "w.mediaId")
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
    .selectFrom("qualityProfiles as p")
    .selectAll("p")
    .select((eb) =>
      jsonArrayFrom(
        eb
          .selectFrom("qualityProfileCustomFormats as l")
          .innerJoin("customFormats as f", "f.id", "l.customFormatId")
          .select([
            "f.name",
            "f.conditions",
            "l.score",
            "l.required",
            "l.forbidden",
          ])
          .whereRef("l.qualityProfileId", "=", "p.id")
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
          minResolution: p.minResolution,
          cutoffResolution: p.cutoffResolution,
          preferredSources: p.preferredSources,
          preferredCodecs: p.preferredCodecs,
          preferredLanguages: p.preferredLanguages,
          prioritizedTrackers: p.prioritizedTrackers,
          preferTrackerOverQuality: p.preferTrackerOverQuality,
          maxSizeGb: p.maxSizeGb,
          requireHdr: p.requireHdr,
          preferHdr: p.preferHdr,
          minSeeders: p.minSeeders,
          customFormats: p.formats.map((format) => ({
            name: format.name,
            conditions: parseFormatConditions(format.conditions),
            score: format.score,
            required: format.required,
            forbidden: format.forbidden,
          })),
        },
        delay: delaySettingsOf({
          grabDelayMinutes: p.grabDelayMinutes,
          bypassDelayIfCutoffMet: p.bypassDelayIfCutoffMet,
        }),
      },
    ]),
  );
}
