import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import { airDateToDate } from "@rawkoon/api/services/library/airDate";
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

export function findLibraryMediaRow(id: number) {
  return db.orm.public.LibraryMedia.whereUnique({ id }).first();
}

// An in-flight grab keeps its status; only the search counter is reset.
const IN_FLIGHT = ["downloading", "upgrading"];

export async function resetMovieForManualSearch(id: number) {
  requireRow(
    await db.orm.public.LibraryMedia.whereUnique({ id }).updateFirst({
      searchAttempts: 0,
    }),
  );
  return db.orm.public.LibraryMedia.where({ id })
    .where((m) => m.status.notIn(IN_FLIGHT))
    .updateAndCount({
      status: await reopenedStatus({ mediaId: id, episodeId: null }),
    });
}

export async function findEpisodeOfMedia(mediaId: number, episodeId: number) {
  const row = await db.orm.public.LibraryEpisode.where({
    id: episodeId,
    mediaId,
  }).first();
  return row === null ? null : { ...row, airDate: airDateToDate(row.airDate) };
}

export async function resetEpisodeForManualSearch(
  mediaId: number,
  episodeId: number,
) {
  requireRow(
    await db.orm.public.LibraryEpisode.whereUnique({
      id: episodeId,
    }).updateFirst({ searchAttempts: 0 }),
  );
  return db.orm.public.LibraryEpisode.where({ id: episodeId })
    .where((e) => e.status.notIn(IN_FLIGHT))
    .updateAndCount({
      status: await reopenedStatus({ mediaId, episodeId }),
    });
}

export async function retrySkippedEpisodes(
  mediaId: number,
  season: number,
): Promise<number> {
  // An episode that already has a file goes back to downloaded, not the search queue.
  const skipped = () =>
    db.orm.public.LibraryEpisode.where({ mediaId, season, status: "skipped" });
  const [missing, kept] = await Promise.all([
    skipped()
      .where((e) => e.files.none())
      .updateAndCount({ status: "wanted", searchAttempts: 0 }),
    skipped()
      .where((e) => e.files.some())
      .updateAndCount({ status: "downloaded", searchAttempts: 0 }),
  ]);
  return missing + kept;
}

export async function countDownloadingEpisodes(
  mediaId: number,
  season: number,
) {
  return (
    await db.orm.public.LibraryEpisode.where({
      mediaId,
      season,
      status: "downloading",
    }).aggregate((a) => ({ n: a.count() }))
  ).n;
}

export async function listWantedEpisodes(mediaId: number, season: number) {
  const rows = await db.orm.public.LibraryEpisode.where({
    mediaId,
    season,
    status: "wanted",
  }).all();
  return rows.map((e) => ({ ...e, airDate: airDateToDate(e.airDate) }));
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
      ? db.orm.public.LibraryEpisode.where({ id: episodeId, mediaId })
          .select("id", "season", "episode")
          .first()
      : null,
    db.orm.public.LibraryEpisode.where({ mediaId })
      .select("id", "season", "episode")
      .all(),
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

export function findLibraryMediaForUpgrade(id: number) {
  return db.orm.public.LibraryMedia.whereUnique({ id })
    .select("id", "type", "status", "qualityProfileId")
    .first();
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
    requireRow(
      await db.orm.public.LibraryMedia.whereUnique({ id }).updateFirst({
        status: "upgrading",
      }),
    );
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
    : await db.orm.public.LibraryEpisode.where({
        mediaId: id,
        status: "downloaded",
      })
        .select("id")
        .all();

  await db.orm.public.LibraryEpisode.where((e) =>
    e.id.in(episodes.map((ep) => ep.id)),
  ).updateAndCount({ status: "upgrading" });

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
