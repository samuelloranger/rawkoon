import { and, or } from "@prisma/orm-postgres/orm-client";
import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import { searchLibraryTarget } from "@rawkoon/api/services/searchLibraryTarget";
import { activeShowGrabCovers } from "@rawkoon/api/services/activeShowGrab";
import { MAX_LIBRARY_GRAB_ATTEMPTS } from "@rawkoon/api/constants/libraryGrab";
import {
  isGrabSearchDue,
  recordEpisodeMiss,
  recordSeasonPackMiss,
} from "@rawkoon/api/services/grab/grabAttempts";
import { APP_DISPLAY_TIMEZONE, localDateYmd } from "@rawkoon/shared/utils/date";

export async function checkEpisodeReleases(): Promise<void> {
  // airDate is a calendar day (Postgres DATE) meant to be read in the app's
  // display timezone — NY, not UTC. Episodes are eligible once NY local time
  // has passed that day's midnight, with a 60-min grace for indexers.
  const nowMinusGrace = new Date(Date.now() - 60 * 60 * 1000);
  // The cutoff is the display-timezone day itself; a "YYYY-MM-DD" string compares with the DATE column.
  const cutoff = localDateYmd(APP_DISPLAY_TIMEZONE, nowMinusGrace);

  const found = await db.orm.public.LibraryEpisode.where({
    status: "wanted",
    monitored: true,
  })
    .where((e) => e.airDate.lte(cutoff))
    .where((e) => e.files.none())
    .where((e) => e.media.some({ type: "show", monitored: true }))
    .where((e) => e.searchAttempts.lt(MAX_LIBRARY_GRAB_ATTEMPTS))
    .include("media", (m) =>
      m.select(
        "id",
        "title",
        "searchTitle",
        "originalTitle",
        "qualityProfileId",
      ),
    )
    .all();
  // media is a required relation; the include types it as nullable.
  const candidates = found.map((ep) => ({
    ...ep,
    media: requireRow(ep.media),
  }));

  // Episodes stay "wanted" while a show-level pack carrying their season downloads or imports.
  const covers = await activeShowGrabCovers([
    ...new Set(candidates.map((ep) => ep.mediaId)),
  ]);
  const episodes = candidates.filter(
    (ep) => !covers.get(ep.mediaId)?.(ep.season),
  );

  // Group episodes by mediaId:season to detect pack-eligible seasons.
  const seasonGroups = new Map<string, (typeof episodes)[number][]>();
  for (const ep of episodes) {
    const key = `${ep.mediaId}:${ep.season}`;
    const list = seasonGroups.get(key) ?? [];
    list.push(ep);
    seasonGroups.set(key, list);
  }

  // A season is pack-eligible when every monitored episode is in the
  // "wanted + aired + no files" set — i.e. nothing has been grabbed yet.
  const packEligibleIds = new Set<number>();

  if (seasonGroups.size > 0) {
    // One groupBy for every season in play, not one count per season.
    const monitoredCounts = await db.orm.public.LibraryEpisode.where((e) =>
      or(
        ...[...seasonGroups.values()].map((g) =>
          and(e.mediaId.eq(g[0].mediaId), e.season.eq(g[0].season)),
        ),
      ),
    )
      .where({ monitored: true })
      .groupBy("mediaId", "season")
      .aggregate((a) => ({ n: a.count() }));
    const totalBySeason = new Map(
      monitoredCounts.map((r) => [`${r.mediaId}:${r.season}`, r.n]),
    );

    for (const [key, groupEps] of seasonGroups) {
      if (groupEps.length === (totalBySeason.get(key) ?? 0)) {
        for (const ep of groupEps) packEligibleIds.add(ep.id);
      }
    }
  }

  for (const [key, groupEps] of seasonGroups) {
    if (!groupEps.every((ep) => packEligibleIds.has(ep.id))) continue;
    if (!groupEps.some((ep) => isGrabSearchDue(ep))) continue;

    const [mediaIdStr, seasonStr] = key.split(":");
    const mediaId = Number(mediaIdStr);
    const season = Number(seasonStr);
    const media = groupEps[0].media;

    try {
      // The scheduled episode checks never published outcomes; keep it so.
      const { result, countsAsMiss } = await searchLibraryTarget(
        media,
        { kind: "season", season },
        { trigger: "scheduled", publish: false },
      );

      if (!countsAsMiss || result.grabbed) continue;

      await recordSeasonPackMiss(mediaId, season, groupEps, result.reason);
    } catch (e) {
      console.warn(
        `[checkEpisodeReleases] Season pack failed for media ${mediaId} S${season}:`,
        e,
      );
    }
  }

  const individualEpisodes = episodes.filter(
    (ep) => !packEligibleIds.has(ep.id) && isGrabSearchDue(ep),
  );

  for (const ep of individualEpisodes) {
    try {
      const { result, countsAsMiss } = await searchLibraryTarget(
        ep.media,
        {
          kind: "episode",
          episodeId: ep.id,
          season: ep.season,
          episode: ep.episode,
        },
        { trigger: "scheduled", publish: false },
      );

      if (!countsAsMiss || result.grabbed) continue;

      await recordEpisodeMiss(
        { id: ep.id, mediaId: ep.media.id, searchAttempts: ep.searchAttempts },
        result.reason,
      );
    } catch (e) {
      console.warn(`[checkEpisodeReleases] Failed for episode ${ep.id}:`, e);
    }
  }
}
