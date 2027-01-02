import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import {
  episodeMapKey,
  resolveGrabEpisodeId,
} from "@rawkoon/api/services/grab/grabEpisodeResolver";
import {
  loadProfileWithFormats,
  profileToScoreInput,
} from "@rawkoon/api/services/mediaGrabber/mediaGrabberHelpers";
import {
  addJob,
  QUEUE_NAMES,
  SCHEDULED_JOB_NAMES,
} from "@rawkoon/api/services/queueService";
import { reopenedStatus } from "@rawkoon/api/services/library/targetHasFileOnDisk";
import { downloadedEpisodesFailingProfile } from "@rawkoon/api/services/upgradeTargets";

export async function findLibraryMediaRow(id: number) {
  const row = await db
    .selectFrom("libraryMedia")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ?? null;
}

// An in-flight grab keeps its status; only the search counter is reset.
const IN_FLIGHT = ["downloading", "upgrading"] as const;

export async function resetMovieForManualSearch(id: number) {
  await touch(db, "libraryMedia")
    .set({ searchAttempts: 0 })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  const result = await touch(db, "libraryMedia")
    .set({ status: await reopenedStatus({ mediaId: id, episodeId: null }) })
    .where("id", "=", id)
    .where("status", "not in", IN_FLIGHT)
    .executeTakeFirstOrThrow();
  return { count: Number(result.numUpdatedRows) };
}

export async function findEpisodeOfMedia(mediaId: number, episodeId: number) {
  const row = await db
    .selectFrom("libraryEpisodes")
    .selectAll()
    .where("id", "=", episodeId)
    .where("mediaId", "=", mediaId)
    .limit(1)
    .executeTakeFirst();
  return row ?? null;
}

export async function resetEpisodeForManualSearch(
  mediaId: number,
  episodeId: number,
) {
  await db
    .updateTable("libraryEpisodes")
    .set({ searchAttempts: 0 })
    .where("id", "=", episodeId)
    .returning("id")
    .executeTakeFirstOrThrow();
  const result = await db
    .updateTable("libraryEpisodes")
    .set({ status: await reopenedStatus({ mediaId, episodeId }) })
    .where("id", "=", episodeId)
    .where("status", "not in", IN_FLIGHT)
    .executeTakeFirstOrThrow();
  return { count: Number(result.numUpdatedRows) };
}

export async function retrySkippedEpisodes(
  mediaId: number,
  season: number,
): Promise<number> {
  // An episode that already has a file goes back to downloaded, not the search queue.
  const skipped = (hasFile: boolean) =>
    db
      .updateTable("libraryEpisodes")
      .where("mediaId", "=", mediaId)
      .where("season", "=", season)
      .where("status", "=", "skipped")
      .where((eb) => {
        const file = eb
          .selectFrom("mediaFiles as f")
          .select("f.id")
          .whereRef("f.episodeId", "=", "libraryEpisodes.id");
        return hasFile ? eb.exists(file) : eb.not(eb.exists(file));
      });
  const [missing, kept] = await Promise.all([
    skipped(false)
      .set({ status: "wanted", searchAttempts: 0 })
      .executeTakeFirstOrThrow(),
    skipped(true)
      .set({ status: "downloaded", searchAttempts: 0 })
      .executeTakeFirstOrThrow(),
  ]);
  return Number(missing.numUpdatedRows) + Number(kept.numUpdatedRows);
}

export async function countDownloadingEpisodes(
  mediaId: number,
  season: number,
): Promise<number> {
  const { n } = await db
    .selectFrom("libraryEpisodes")
    .select((eb) => eb.fn.countAll().as("n"))
    .where("mediaId", "=", mediaId)
    .where("season", "=", season)
    .where("status", "=", "downloading")
    .executeTakeFirstOrThrow();
  return Number(n);
}

export async function listWantedEpisodes(mediaId: number, season: number) {
  const rows = await db
    .selectFrom("libraryEpisodes")
    .selectAll()
    .where("mediaId", "=", mediaId)
    .where("season", "=", season)
    .where("status", "=", "wanted")
    .execute();
  return rows;
}

/**
 * Reconciles the requested episode against the release's own SxxExx.
 * The interactive search panel tags every grab with a single episode
 * context, so grabbing a different episode's release from that panel
 * would mislink it and make the post-processor render every grab to
 * the same destination (later grabs then fail with EEXIST).
 * With no episode context, a single-episode release is linked from its
 * SxxExx so it isn't keyed as a season pack.
 */
export async function resolveShowGrabEpisode(
  mediaId: number,
  episodeId: number | undefined,
  releaseTitle: string,
): Promise<
  { ok: true; episodeId: number | undefined } | { ok: false; reason: string }
> {
  const [requested, allEpisodes] = await Promise.all([
    episodeId != null
      ? db
          .selectFrom("libraryEpisodes")
          .select(["id", "season", "episode"])
          .where("id", "=", episodeId)
          .where("mediaId", "=", mediaId)
          .limit(1)
          .executeTakeFirst()
          .then((row) => row ?? null)
      : null,
    db
      .selectFrom("libraryEpisodes")
      .select(["id", "season", "episode"])
      .where("mediaId", "=", mediaId)
      .execute(),
  ]);
  // A provided episode id that no longer belongs to this item is a
  // stale context — reject rather than silently degrade to a
  // season-pack grab.
  if (episodeId != null && !requested) {
    return { ok: false, reason: "Episode not found for this library item" };
  }
  const resolved = resolveGrabEpisodeId({
    requested,
    releaseTitle,
    episodesBySeasonEpisode: new Map(
      allEpisodes.map((e) => [episodeMapKey(e.season, e.episode), e]),
    ),
  });
  if (!resolved.ok) return { ok: false, reason: resolved.reason };
  return { ok: true, episodeId: resolved.episodeId ?? undefined };
}

export async function findLibraryMediaForUpgrade(id: number) {
  return (
    (await db
      .selectFrom("libraryMedia")
      .select(["id", "type", "status", "qualityProfileId"])
      .where("id", "=", id)
      .executeTakeFirst()) ?? null
  );
}

type UpgradeTarget = {
  id: number;
  type: string;
  qualityProfileId: number | null;
};

/** Marks the title (movie) or its failing episodes (show) as upgrading and queues one search per target; returns the count, or null for a movie with nothing to upgrade. */
export async function enqueueAutoUpgrade(
  media: UpgradeTarget,
): Promise<number | null> {
  const id = media.id;
  if (media.type === "movie") {
    // Only a downloaded movie has a file to upgrade; anything else is wanted or already in flight.
    const marked = await touch(db, "libraryMedia")
      .set({ status: "upgrading" })
      .where("id", "=", id)
      .where("status", "=", "downloaded")
      .returning("id")
      .executeTakeFirst();
    if (!marked) return null;
    await addJob(
      QUEUE_NAMES.SCHEDULED_TASKS,
      SCHEDULED_JOB_NAMES.UPGRADE_MEDIA_SEARCH,
      { mediaId: id, episodeId: null },
    );
    return 1;
  }
  // Only the episodes whose files fail the profile; without a profile
  // nothing can be judged, so every downloaded episode is searched.
  const profile =
    media.qualityProfileId != null
      ? await loadProfileWithFormats(media.qualityProfileId)
      : null;
  const episodes = profile
    ? (
        await downloadedEpisodesFailingProfile(id, profileToScoreInput(profile))
      ).map((epId) => ({ id: epId }))
    : await db
        .selectFrom("libraryEpisodes")
        .select("id")
        .where("mediaId", "=", id)
        .where("status", "=", "downloaded")
        .execute();

  await db
    .updateTable("libraryEpisodes")
    .set({ status: "upgrading" })
    .where(
      "id",
      "in",
      episodes.map((ep) => ep.id),
    )
    .executeTakeFirstOrThrow();

  await Promise.all(
    episodes.map((ep) =>
      addJob(
        QUEUE_NAMES.SCHEDULED_TASKS,
        SCHEDULED_JOB_NAMES.UPGRADE_MEDIA_SEARCH,
        { mediaId: id, episodeId: ep.id },
      ),
    ),
  );
  return episodes.length;
}
