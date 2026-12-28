import type { ExpressionBuilder } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";
import {
  recordEpisodeMiss,
  recordMovieMiss,
  recordSeasonPackMiss,
} from "@rawkoon/api/services/grab/grabAttempts";
import {
  blocklistedTitles,
  pickReleaseForGrab,
} from "@rawkoon/api/utils/medias/pickReleaseForGrab";
import { loadEnabledAiProviderConfig } from "@rawkoon/api/services/aiProvider/client";
import type { AiProviderConfig } from "@rawkoon/api/utils/integrations/types";
import type { AiPickMediaContext } from "@rawkoon/api/utils/medias/buildAiPickPrompt";
import { AI_DECLINED_REASON } from "@rawkoon/api/constants/libraryGrab";
import { grabRelease } from "@rawkoon/api/services/mediaGrabber/mediaGrabberGrab";
import {
  loadProfileWithFormats,
  profileToScoreInput,
} from "@rawkoon/api/services/mediaGrabber/mediaGrabberHelpers";
import type { GrabPendingReason } from "@rawkoon/shared/types";
import type { NormalizedRelease } from "@rawkoon/api/services/indexerManager/types";
import { scoreReleasesForProfile } from "@rawkoon/api/utils/medias/pickBestRelease";

/** Rows older than this are leftovers from a target that never came due. */
const PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type PendingRow = {
  id: number;
  targetKey: string;
  mediaId: number;
  episodeId: number | null;
  season: number | null;
  release: unknown;
  score: number;
  source: string | null;
};

// The column is written only by evaluateDelay from a NormalizedRelease.
const asRelease = (v: unknown) => v as NormalizedRelease;

/** Whether a media file belongs to the episode. */
const episodeHasFiles = (eb: ExpressionBuilder<DB, "library_episodes">) =>
  eb.exists(
    eb
      .selectFrom("media_files")
      .select("media_files.id")
      .whereRef("media_files.episode_id", "=", "library_episodes.id"),
  );

/** Monitored, wanted episodes of one season with no file. */
const wantedSeasonEpisodes = (mediaId: number, season: number) =>
  db
    .selectFrom("library_episodes")
    .where("library_episodes.media_id", "=", mediaId)
    .where("library_episodes.season", "=", season)
    .where("library_episodes.monitored", "=", true)
    .where("library_episodes.status", "=", "wanted")
    .where((eb) => eb.not(episodeHasFiles(eb)));

/** True while nothing has satisfied the target: still monitored, wanted, and fileless. */
async function isStillWanted(row: PendingRow): Promise<boolean> {
  if (row.episodeId != null) {
    const ep = await db
      .selectFrom("library_episodes")
      .innerJoin(
        "library_media",
        "library_media.id",
        "library_episodes.media_id",
      )
      .select((eb) => [
        "library_episodes.monitored",
        "library_episodes.status",
        "library_media.monitored as mediaMonitored",
        episodeHasFiles(eb).as("hasFiles"),
      ])
      .where("library_episodes.id", "=", row.episodeId)
      .executeTakeFirst();
    return Boolean(
      ep &&
        ep.monitored &&
        ep.mediaMonitored &&
        ep.status === "wanted" &&
        !ep.hasFiles,
    );
  }
  const media = await db
    .selectFrom("library_media")
    .select((eb) => [
      "library_media.monitored",
      "library_media.status",
      eb
        .exists(
          eb
            .selectFrom("media_files")
            .select("media_files.id")
            .whereRef("media_files.media_id", "=", "library_media.id"),
        )
        .as("hasFiles"),
    ])
    .where("library_media.id", "=", row.mediaId)
    .executeTakeFirst();
  if (!media?.monitored) return false;
  if (row.season != null) {
    const wanted = await wantedSeasonEpisodes(row.mediaId, row.season)
      .select((eb) => eb.fn.countAll().as("n"))
      .executeTakeFirstOrThrow();
    return Number(wanted.n) > 0;
  }
  return media.status === "wanted" && !media.hasFiles;
}

/** Count a failed replay like a failed sweep, so a persistent failure still reaches the skip cap. */
async function recordMiss(row: PendingRow, reason: string): Promise<void> {
  if (row.episodeId != null) {
    const ep = await db
      .selectFrom("library_episodes")
      .select([
        "id",
        "media_id as mediaId",
        "search_attempts as searchAttempts",
      ])
      .where("id", "=", row.episodeId)
      .executeTakeFirst();
    if (ep) await recordEpisodeMiss(ep, reason);
    return;
  }
  if (row.season != null) {
    const episodes = await wantedSeasonEpisodes(row.mediaId, row.season)
      .select([
        "library_episodes.id",
        "library_episodes.search_attempts as searchAttempts",
      ])
      .execute();
    await recordSeasonPackMiss(row.mediaId, row.season, episodes, reason);
    return;
  }
  const media = await db
    .selectFrom("library_media")
    .select(["id", "search_attempts as searchAttempts"])
    .where("id", "=", row.mediaId)
    .executeTakeFirst();
  if (media) await recordMovieMiss(media, reason);
}

/**
 * The AI judge's pick among a target's held releases: its guid, "declined" when
 * it answered that none fits, or null to keep the classic order (AI off, one
 * candidate, or a failed call).
 */
async function judgeHeld(opts: {
  first: PendingRow;
  media: { title: string; year: number | null; type: string };
  candidates: NormalizedRelease[];
  profile: ReturnType<typeof profileToScoreInput> | null;
  aiConfig: AiProviderConfig | null;
  source: string | null;
}): Promise<{ guid: string; reasoning?: string } | "declined" | null> {
  const { first, media, aiConfig } = opts;
  if (!aiConfig || opts.candidates.length < 2) return null;

  let season = first.season;
  let episode: number | null = null;
  if (first.episodeId != null) {
    const ep = await db
      .selectFrom("library_episodes")
      .select(["season", "episode"])
      .where("id", "=", first.episodeId)
      .executeTakeFirst();
    season = ep?.season ?? null;
    episode = ep?.episode ?? null;
  }
  const mediaContext: AiPickMediaContext = {
    title: media.title,
    year: media.type === "movie" ? media.year : null,
    type: media.type,
    season,
    episode,
  };

  const rss = opts.source === "rss";
  const best = await pickReleaseForGrab({
    candidates: opts.candidates,
    profile: opts.profile,
    mediaContext: { ...mediaContext, profile: opts.profile },
    aiConfig,
    feature: rss ? "release_pick_rss" : "release_pick_search",
    trigger: rss ? "rss" : "scheduled",
    mediaId: first.mediaId,
  });
  if (!best) return null;
  if ("declined" in best) {
    console.log(
      `[processPendingReleases] AI judge found no fitting release for ${media.title}: ${best.reasoning}`,
    );
    return "declined";
  }
  return best.picked_by === "ai"
    ? { guid: best.release.guid, reasoning: best.ai_reasoning }
    : null;
}

/**
 * Grab the best held release for every target whose delay window has ended.
 * Targets that were satisfied or unmonitored meanwhile are dropped without a grab.
 * `onlyTargetKey` limits the pass to one target, for a manual "grab now".
 */
export async function processPendingReleases(
  now = new Date(),
  onlyTargetKey?: string,
): Promise<{
  grabbed: number;
  dropped: number;
  /** Why the last target that was not grabbed was not; null when nothing missed. */
  reason: GrabPendingReason | null;
}> {
  await db
    .deleteFrom("pending_releases")
    .where("created_at", "<", new Date(now.getTime() - PENDING_TTL_MS))
    .execute();

  const due = await db
    .selectFrom("pending_releases")
    .select("target_key as targetKey")
    .where("grab_after", "<=", now)
    .$if(Boolean(onlyTargetKey), (q) =>
      q.where("target_key", "=", onlyTargetKey!),
    )
    .groupBy("target_key")
    // Oldest target first.
    .orderBy((eb) => eb.fn.min("id"))
    .execute();

  let grabbed = 0;
  let dropped = 0;
  let reason: GrabPendingReason | null = null;
  // Loaded once per pass, and only when something is due.
  let aiConfig: Promise<AiProviderConfig | null> | null = null;
  for (const { targetKey } of due) {
    try {
      const rows = await db
        .selectFrom("pending_releases")
        .select([
          "id",
          "target_key as targetKey",
          "source",
          "media_id as mediaId",
          "episode_id as episodeId",
          "season",
          "release",
          "score",
        ])
        .where("target_key", "=", targetKey)
        .execute();
      const first = rows[0];
      if (!first) continue;

      if (!(await isStillWanted(first))) {
        await db
          .deleteFrom("pending_releases")
          .where("target_key", "=", targetKey)
          .execute();
        dropped++;
        reason = "not_wanted";
        continue;
      }

      const media =
        (await db
          .selectFrom("library_media")
          .select([
            "quality_profile_id as qualityProfileId",
            "title",
            "year",
            "type",
          ])
          .where("id", "=", first.mediaId)
          .executeTakeFirst()) ?? null;
      const profile = media?.qualityProfileId
        ? await loadProfileWithFormats(media.qualityProfileId)
        : null;

      // Re-score so a profile edited during the window is honoured; without a
      // profile the scorer is a no-op, so fall back to the score stored at pick time.
      const storedScore = new Map(
        rows.map((r) => [asRelease(r.release).guid, r.score]),
      );
      const ordered = scoreReleasesForProfile(
        rows.map((r) => asRelease(r.release)),
        profile ? profileToScoreInput(profile) : null,
      )
        .map((s) => ({
          ...s,
          score: profile ? s.score : (storedScore.get(s.release.guid) ?? 0),
        }))
        .sort((a, b) => b.score - a.score);

      // Same title filter searchAndGrab applies before it tries a release.
      const blocked = await blocklistedTitles(
        ordered.map((s) => s.release.title),
      );
      const sourceByGuid = new Map(
        rows.map((r) => [asRelease(r.release).guid, r.source]),
      );

      const aiBest = media
        ? await judgeHeld({
            first,
            media,
            candidates: rows.map((r) => asRelease(r.release)),
            profile: profile ? profileToScoreInput(profile) : null,
            aiConfig: await (aiConfig ??= loadEnabledAiProviderConfig().catch(
              () => null,
            )),
            source: sourceByGuid.get(asRelease(first.release).guid) ?? null,
          })
        : null;
      if (aiBest === "declined") {
        reason = "all_failed";
        await recordMiss(first, AI_DECLINED_REASON);
        await db
          .deleteFrom("pending_releases")
          .where(
            "id",
            "in",
            rows.map((r) => r.id),
          )
          .execute();
        continue;
      }
      // The judge's choice goes first; the classic order stays as fallbacks.
      const attempts = aiBest
        ? [
            ...ordered.filter((s) => s.release.guid === aiBest.guid),
            ...ordered.filter((s) => s.release.guid !== aiBest.guid),
          ]
        : ordered;

      let success = false;
      let alreadyActive = false;
      let spaceRefused = false;
      let lastReason = "No release could be grabbed";
      for (const candidate of attempts) {
        const aiPicked = candidate.release.guid === aiBest?.guid;
        if (blocked.has(candidate.release.title.toLowerCase())) {
          lastReason = "Blocklisted";
          continue;
        }
        const result = await grabRelease({
          mediaId: first.mediaId,
          episodeId: first.episodeId ?? undefined,
          season: first.season,
          downloadUrl: candidate.downloadUrl,
          releaseTitle: candidate.release.title,
          indexer: candidate.release.indexer,
          sizeBytes: candidate.release.sizeBytes,
          // The type only allows "rss"; scheduled-search rows leave it unset.
          grabSource:
            sourceByGuid.get(candidate.release.guid) === "rss"
              ? "rss"
              : undefined,
          aiPicked,
          ...(aiPicked ? { aiReasoning: aiBest?.reasoning } : {}),
        });
        if (result.grabbed) {
          success = true;
          grabbed++;
          break;
        }
        lastReason = result.reason;
        if (result.refusal === "no_space") spaceRefused = true;
        // Another grab already owns the target; later candidates would hit the same wall.
        if (
          result.refusal === "already_active" ||
          result.refusal === "show_grab_active"
        ) {
          alreadyActive = true;
          break;
        }
      }

      if (success || alreadyActive) {
        if (!success) reason = "already_active";
        await db
          .deleteFrom("pending_releases")
          .where("target_key", "=", targetKey)
          .execute();
      } else if (spaceRefused) {
        reason = "no_space";
        // A full disk isn't a miss; keep the held set and retry once space frees up.
        continue;
      } else {
        reason = "all_failed";
        await recordMiss(first, lastReason);
        // Only the rows this pass read: a poll may have added fresh candidates meanwhile.
        await db
          .deleteFrom("pending_releases")
          .where(
            "id",
            "in",
            rows.map((r) => r.id),
          )
          .execute();
      }
    } catch (e) {
      console.warn(`[processPendingReleases] ${targetKey} failed:`, e);
    }
  }

  if (grabbed > 0 || dropped > 0) {
    console.log(
      `[processPendingReleases] grabbed ${grabbed}, dropped ${dropped} target(s)`,
    );
  }
  return { grabbed, dropped, reason };
}
