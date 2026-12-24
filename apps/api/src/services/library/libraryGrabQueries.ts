import { db } from "@rawkoon/api/db/kysely";
import { camelRow, toColumns } from "@rawkoon/api/db/rows";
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
    .selectFrom("library_media")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? camelRow(row) : null;
}

// An in-flight grab keeps its status; only the search counter is reset.
const IN_FLIGHT = ["downloading", "upgrading"];

export async function resetMovieForManualSearch(id: number) {
  await touch(db, "library_media")
    .set({ search_attempts: 0 })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  const result = await touch(db, "library_media")
    .set({ status: await reopenedStatus({ mediaId: id, episodeId: null }) })
    .where("id", "=", id)
    .where("status", "not in", IN_FLIGHT)
    .executeTakeFirstOrThrow();
  return { count: Number(result.numUpdatedRows) };
}

export async function findEpisodeOfMedia(mediaId: number, episodeId: number) {
  const row = await db
    .selectFrom("library_episodes")
    .selectAll()
    .where("id", "=", episodeId)
    .where("media_id", "=", mediaId)
    .limit(1)
    .executeTakeFirst();
  return row ? camelRow(row) : null;
}

export async function resetEpisodeForManualSearch(
  mediaId: number,
  episodeId: number,
) {
  await db
    .updateTable("library_episodes")
    .set({ search_attempts: 0 })
    .where("id", "=", episodeId)
    .returning("id")
    .executeTakeFirstOrThrow();
  const result = await db
    .updateTable("library_episodes")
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
      .updateTable("library_episodes")
      .where("media_id", "=", mediaId)
      .where("season", "=", season)
      .where("status", "=", "skipped")
      .where((eb) => {
        const file = eb
          .selectFrom("media_files as f")
          .select("f.id")
          .whereRef("f.episode_id", "=", "library_episodes.id");
        return hasFile ? eb.exists(file) : eb.not(eb.exists(file));
      });
  const [missing, kept] = await Promise.all([
    skipped(false)
      .set({ status: "wanted", search_attempts: 0 })
      .executeTakeFirstOrThrow(),
    skipped(true)
      .set({ status: "downloaded", search_attempts: 0 })
      .executeTakeFirstOrThrow(),
  ]);
  return Number(missing.numUpdatedRows) + Number(kept.numUpdatedRows);
}

export async function countDownloadingEpisodes(
  mediaId: number,
  season: number,
): Promise<number> {
  const { n } = await db
    .selectFrom("library_episodes")
    .select((eb) => eb.fn.countAll().as("n"))
    .where("media_id", "=", mediaId)
    .where("season", "=", season)
    .where("status", "=", "downloading")
    .executeTakeFirstOrThrow();
  return Number(n);
}

export async function listWantedEpisodes(mediaId: number, season: number) {
  const rows = await db
    .selectFrom("library_episodes")
    .selectAll()
    .where("media_id", "=", mediaId)
    .where("season", "=", season)
    .where("status", "=", "wanted")
    .execute();
  return rows.map(camelRow);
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
          .selectFrom("library_episodes")
          .select(["id", "season", "episode"])
          .where("id", "=", episodeId)
          .where("media_id", "=", mediaId)
          .limit(1)
          .executeTakeFirst()
          .then((row) => row ?? null)
      : null,
    db
      .selectFrom("library_episodes")
      .select(["id", "season", "episode"])
      .where("media_id", "=", mediaId)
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
      .selectFrom("library_media")
      .select([
        "id",
        "type",
        "status",
        "quality_profile_id as qualityProfileId",
      ])
      .where("id", "=", id)
      .executeTakeFirst()) ?? null
  );
}

type UpgradeTarget = {
  id: number;
  type: string;
  qualityProfileId: number | null;
};

/** Marks the title (movie) or its failing episodes (show) as upgrading and queues one search per target; returns the count. */
export async function enqueueAutoUpgrade(
  media: UpgradeTarget,
): Promise<number> {
  const id = media.id;
  if (media.type === "movie") {
    await touch(db, "library_media")
      .set({ status: "upgrading" })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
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
        .selectFrom("library_episodes")
        .select("id")
        .where("media_id", "=", id)
        .where("status", "=", "downloaded")
        .execute();

  await db
    .updateTable("library_episodes")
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
