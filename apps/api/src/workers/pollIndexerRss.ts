import { getActiveIndexerManager } from "@rawkoon/api/services/indexerManager/factory";
import type { NormalizedRelease } from "@rawkoon/api/services/indexerManager/types";
import type { RssRunStats } from "@rawkoon/api/services/rss/rssRunStatus";
import { grabRelease } from "@rawkoon/api/services/mediaGrabber/mediaGrabberGrab";
import { loadEnabledAiProviderConfig } from "@rawkoon/api/services/aiProvider/client";
import {
  clearPending,
  evaluateDelay,
  toDelayCandidate,
} from "@rawkoon/api/services/grab/grabDelay";
import { scoreReleasesForProfile } from "@rawkoon/api/utils/medias/pickBestRelease";
import { pickReleaseForGrab } from "@rawkoon/api/utils/medias/pickReleaseForGrab";
import { mapPool } from "@rawkoon/api/utils/medias/fileFingerprint";

/**
 * Matches used to fan out unbounded, which on a bulk import fired every AI judge
 * call at once. A hosted provider rate-limits that; bound the burst instead.
 */
const GRAB_CONCURRENCY = 3;
import type { AiPickMediaContext } from "@rawkoon/api/utils/medias/buildAiPickPrompt";
import {
  extractTitleFromRelease,
  logRssMatch,
  matchableRssRelease,
  movieMediaContext,
  normalizedTitleSet,
  RSS_EARLY_MOVIE_DAYS,
  rssMovieReleaseAllowed,
  titleMatches,
  tvMediaContext,
} from "@rawkoon/api/workers/rssReleaseMatching";
import {
  grabProfiles,
  rssIndexerIds,
  wantedEpisodes as findWantedEpisodes,
  wantedMovies as findWantedMovies,
} from "@rawkoon/api/workers/pollIndexerRssQueries";
import { pollIndexerRssBooks } from "@rawkoon/api/workers/pollIndexerRssBooks";
import {
  APP_DISPLAY_TIMEZONE,
  localDateYmd,
  toUtcMidnightDate,
} from "@rawkoon/shared/utils/date";

export async function pollIndexerRss(): Promise<RssRunStats | null> {
  const adapter = await getActiveIndexerManager();
  if (!adapter) return null;

  const rssIndexers = await rssIndexerIds(adapter.name);
  if (!rssIndexers.length) return null;

  console.log(
    `[pollIndexerRss] Polling ${adapter.name} RSS for indexers: ${rssIndexers.join(", ")}`,
  );

  const aiConfig = await loadEnabledAiProviderConfig();
  if (aiConfig) {
    console.log(
      "[pollIndexerRss] AI Provider enabled — will use AI pick with classic fallback",
    );
  }

  // Books run their own pass over categories 7000 + 3000 (no-op unless the
  // feature is enabled). Done before the media early-return so a feed with no
  // movie or TV releases still gets its books swept.
  const bookStats = await pollIndexerRssBooks(adapter, rssIndexers);

  const releases = await adapter.fetchRss(rssIndexers);
  if (!releases.length) {
    console.log("[pollIndexerRss] No releases in media RSS feed");
    return {
      releases_found: bookStats.found,
      releases_grabbed: bookStats.grabbed,
      releases_grabbed_by_ai: 0,
      indexers: [],
    };
  }

  const indexerCounts = new Map<string, number>();
  for (const r of releases) {
    const name = r.indexer ?? "Unknown";
    indexerCounts.set(name, (indexerCounts.get(name) ?? 0) + 1);
  }

  const todayCutoff = toUtcMidnightDate(localDateYmd(APP_DISPLAY_TIMEZONE));
  const earlyMovieCutoff = new Date(
    todayCutoff.getTime() + RSS_EARLY_MOVIE_DAYS * 24 * 60 * 60 * 1000,
  );
  const nowMinusGrace = new Date(Date.now() - 60 * 60 * 1000);
  const episodeCutoff = toUtcMidnightDate(
    localDateYmd(APP_DISPLAY_TIMEZONE, nowMinusGrace),
  );

  const [wantedMovies, wantedEpisodes] = await Promise.all([
    findWantedMovies(earlyMovieCutoff),
    findWantedEpisodes(episodeCutoff),
  ]);

  const normalizedMovies = wantedMovies.map((m) => ({
    ...m,
    normalizedTitles: normalizedTitleSet(m),
  }));
  const normalizedEpisodes = wantedEpisodes.map((ep) => ({
    ...ep,
    normalizedTitles: normalizedTitleSet(ep),
  }));

  type WantedEpisode = (typeof normalizedEpisodes)[number];
  // One entry per season whose monitored episodes are all wanted.
  const packEligibleSeasons = new Map<string, WantedEpisode>();
  for (const ep of normalizedEpisodes) {
    const key = `${ep.mediaId}:${ep.season}`;
    if (ep.seasonComplete && !packEligibleSeasons.has(key))
      packEligibleSeasons.set(key, ep);
  }

  // Collect all matching RSS releases per episode/movie/season-pack before scoring.
  // Multiple releases across indexers may match the same item.
  const seasonPackCandidates = new Map<
    string,
    { match: WantedEpisode; releases: NormalizedRelease[] }
  >();
  const episodeCandidates = new Map<
    number,
    {
      match: WantedEpisode;
      releases: NormalizedRelease[];
    }
  >();
  const movieCandidates = new Map<
    number,
    {
      match: (typeof normalizedMovies)[number];
      releases: NormalizedRelease[];
    }
  >();

  for (const release of releases) {
    const parsed = matchableRssRelease(release.title);
    if (!parsed) continue;

    if (parsed.season !== null && parsed.episode === null) {
      // Season pack — match against pack-eligible seasons
      let pack: WantedEpisode | undefined;
      for (const candidate of packEligibleSeasons.values()) {
        if (
          candidate.season === parsed.season &&
          titleMatches(candidate.normalizedTitles, parsed)
        ) {
          pack = candidate;
          break;
        }
      }
      if (!pack) continue;
      const key = `${pack.mediaId}:${pack.season}`;
      const entry = seasonPackCandidates.get(key);
      if (entry) entry.releases.push(release);
      else seasonPackCandidates.set(key, { match: pack, releases: [release] });
      continue;
    }

    if (parsed.season !== null && parsed.episode !== null) {
      const match = normalizedEpisodes.find(
        (ep) =>
          titleMatches(ep.normalizedTitles, parsed) &&
          ep.season === parsed.season &&
          ep.episode === parsed.episode,
      );
      if (match) {
        const entry = episodeCandidates.get(match.id);
        if (entry) {
          entry.releases.push(release);
        } else {
          episodeCandidates.set(match.id, { match, releases: [release] });
        }
      }
    } else {
      const match = normalizedMovies.find((m) => {
        if (!titleMatches(m.normalizedTitles, parsed)) return false;
        if (parsed.year !== null && m.year !== null && m.year !== parsed.year)
          return false;
        return rssMovieReleaseAllowed(
          release.title,
          m.digitalReleaseDate,
          todayCutoff,
        );
      });
      if (match) {
        const entry = movieCandidates.get(match.id);
        if (entry) {
          entry.releases.push(release);
        } else {
          movieCandidates.set(match.id, { match, releases: [release] });
        }
      }
    }
  }

  // Batch-load all quality profiles needed across episodes, movies, and season packs.
  const profileIds = new Set<number>();
  for (const { match } of episodeCandidates.values()) {
    if (match.qualityProfileId != null) profileIds.add(match.qualityProfileId);
  }
  for (const { match } of movieCandidates.values()) {
    if (match.qualityProfileId != null) profileIds.add(match.qualityProfileId);
  }
  for (const { match } of seasonPackCandidates.values()) {
    if (match.qualityProfileId != null) profileIds.add(match.qualityProfileId);
  }

  const profileMap = await grabProfiles([...profileIds]);

  type GrabResult = { grabbed: boolean; ai: boolean };

  async function processGrabMatch(
    candidates: NormalizedRelease[],
    profileId: number | null,
    mediaContext: AiPickMediaContext,
    label: string,
    grabArgs: Omit<
      Parameters<typeof grabRelease>[0],
      | "grabSource"
      | "aiPicked"
      | "aiReasoning"
      | "downloadUrl"
      | "releaseTitle"
      | "indexer"
    >,
    warnTag: string,
  ): Promise<GrabResult> {
    const profile = profileId ? profileMap.get(profileId) : undefined;
    const profileInput = profile?.scoring ?? null;

    // Decide before the AI pick so a held-back match doesn't spend a judge call every poll.
    const delaySettings = profile?.delay ?? {
      minutes: 0,
      bypassIfCutoffMet: true,
    };
    if (profileInput && delaySettings.minutes > 0) {
      try {
        const decision = await evaluateDelay({
          target: {
            mediaId: grabArgs.mediaId,
            episodeId: grabArgs.episodeId ?? null,
            season: grabArgs.season ?? null,
          },
          settings: delaySettings,
          cutoffResolution: profileInput.cutoffResolution,
          source: "rss",
          candidates: scoreReleasesForProfile(candidates, profileInput).map(
            (s) => toDelayCandidate(s.release, s.score),
          ),
        });
        if (decision.delay) {
          console.log(
            `[pollIndexerRss] Holding ${label} until ${decision.grabAfter.toISOString()} (grab delay)`,
          );
          return { grabbed: false, ai: false };
        }
      } catch (e) {
        console.warn(`[pollIndexerRss] delay check failed for ${warnTag}:`, e);
      }
    }

    const best = await pickReleaseForGrab({
      candidates,
      profile: profileInput,
      mediaContext: { ...mediaContext, profile: profileInput },
      aiConfig,
      feature: "release_pick_rss",
      trigger: "rss",
      mediaId: grabArgs.mediaId,
    });

    if (!best) {
      console.log(
        `[pollIndexerRss] No qualifying release for ${label} (${candidates.length} candidate(s) rejected by profile)`,
      );
      return { grabbed: false, ai: false };
    }
    if ("declined" in best) {
      console.log(
        `[pollIndexerRss] AI judge found no fitting release for ${label}: ${best.reasoning}`,
      );
      return { grabbed: false, ai: false };
    }

    logRssMatch(best, label);

    // Await the grab so the run status counts real grabs, not picks: grabRelease
    // returns grabbed:false (blocklisted, duplicate active target, fetch failure)
    // without throwing, and reporting a pick as a grab overstates the RSS result.
    let didGrab = false;
    try {
      const result = await grabRelease({
        ...grabArgs,
        downloadUrl: best.downloadUrl,
        releaseTitle: best.release.title,
        indexer: best.release.indexer,
        grabSource: "rss",
        sizeBytes: best.release.sizeBytes,
        aiPicked: best.picked_by === "ai",
        aiReasoning: best.ai_reasoning,
      });
      didGrab = result.grabbed;
      // Only profiles with a delay ever hold rows; delay 0 stays query-for-query as before.
      if (didGrab && delaySettings.minutes > 0) {
        await clearPending({
          mediaId: grabArgs.mediaId,
          episodeId: grabArgs.episodeId ?? null,
          season: grabArgs.season ?? null,
        }).catch(() => {});
      }
    } catch (e) {
      console.warn(`[pollIndexerRss] grab failed for ${warnTag}:`, e);
    }

    return { grabbed: didGrab, ai: didGrab && best.picked_by === "ai" };
  }

  // A season pack and its own episodes must not both grab: when a pack release
  // matched a season in this feed, drop that season's per-episode candidates
  // (mirrors checkEpisodeReleases' pack/individual mutual exclusion).
  for (const [id, entry] of episodeCandidates) {
    if (
      seasonPackCandidates.has(`${entry.match.mediaId}:${entry.match.season}`)
    ) {
      episodeCandidates.delete(id);
    }
  }

  const grabTasks: Array<() => Promise<GrabResult>> = [
    ...[...episodeCandidates.values()].map(
      ({ match, releases: candidates }) =>
        () =>
          processGrabMatch(
            candidates,
            match.qualityProfileId,
            tvMediaContext(match.title, match.season, match.episode),
            `${match.title} S${match.season}E${match.episode}`,
            { mediaId: match.mediaId, episodeId: match.id },
            `episode ${match.id}`,
          ),
    ),
    ...[...movieCandidates.values()].map(
      ({ match, releases: candidates }) =>
        () =>
          processGrabMatch(
            candidates,
            match.qualityProfileId,
            movieMediaContext(match.title, match.year),
            `${match.title} (${match.year})`,
            { mediaId: match.id },
            `movie ${match.id}`,
          ),
    ),
    ...[...seasonPackCandidates.values()].map(
      ({ match, releases: candidates }) =>
        () =>
          processGrabMatch(
            candidates,
            match.qualityProfileId,
            tvMediaContext(match.title, match.season),
            `season pack ${match.title} S${match.season}`,
            { mediaId: match.mediaId, season: match.season },
            `season pack ${match.mediaId} S${match.season}`,
          ),
    ),
  ];

  const allResults = await mapPool(grabTasks, GRAB_CONCURRENCY, (task) =>
    task(),
  );
  const grabbed = allResults.filter((r) => r.grabbed).length;
  const grabbedByAi = allResults.filter((r) => r.ai).length;

  console.log(
    `[pollIndexerRss] Triggered ${grabbed} grab(s) from ${releases.length} RSS release(s)` +
      (grabbedByAi > 0 ? ` (${grabbedByAi} via AI pick)` : ""),
  );

  return {
    releases_found: releases.length + bookStats.found,
    releases_grabbed: grabbed + bookStats.grabbed,
    releases_grabbed_by_ai: grabbedByAi,
    indexers: Array.from(indexerCounts.entries()).map(
      ([name, releases_found]) => ({
        name,
        releases_found,
      }),
    ),
  };
}

export { extractTitleFromRelease, matchableRssRelease };
