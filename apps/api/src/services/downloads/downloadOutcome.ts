import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
import { reopenedStatus } from "@rawkoon/api/services/library/targetHasFileOnDisk";
import {
  type OutcomeEffects,
  productionOutcomeEffects,
} from "@rawkoon/api/services/downloads/outcomeEffects";

/**
 * The only place a DownloadHistory row reaches a terminal state, and the only writer of the
 * post-process outcome fields. Two mid-import checkpoints stay with their post-processors
 * (see postProcessorSeasonPack and postProcessorBookDownload). Grab-time failures stay in the grab path.
 */

/** The minimum a caller must know about a row to finish it. */
export type DownloadRef = {
  id: number;
  mediaId: number | null;
  episodeId: number | null;
  /** Set instead of mediaId/episodeId when the grab was for a book edition. */
  bookEditionId?: number | null;
  isUpgrade?: boolean;
};

/** Unblock an item with no other active grab: `downloading` -> `wanted`, in-flight upgrade -> `downloaded`. */
export async function revertToWantedIfNoActiveGrabs(
  dh: DownloadRef,
  effects: OutcomeEffects = productionOutcomeEffects,
): Promise<void> {
  // Books first: a book row has no mediaId, so a failed book download would stay "downloading".
  if (dh.bookEditionId != null) {
    const { count: otherBookPending } = await db
      .selectFrom("download_history")
      .select((eb) => eb.fn.countAll().as("count"))
      .where("id", "!=", dh.id)
      .where("failed", "=", false)
      .where("completed_at", "is", null)
      .where("book_edition_id", "=", dh.bookEditionId)
      .executeTakeFirstOrThrow();
    if (Number(otherBookPending) > 0) return;

    await touch(db, "book_editions")
      .set({ status: "wanted" })
      .where("id", "=", dh.bookEditionId)
      .where("status", "=", "downloading")
      .execute();
    await touch(db, "book_editions")
      .set({ status: "downloaded" })
      .where("id", "=", dh.bookEditionId)
      .where("status", "=", "upgrading")
      .execute();

    const reverted = await db
      .selectFrom("book_editions")
      .select("book_id")
      .where("id", "=", dh.bookEditionId)
      .executeTakeFirst();
    if (reverted) effects.bookChanged(reverted.book_id);
    return;
  }

  if (dh.episodeId == null && dh.mediaId == null) return;

  const { count: otherPending } = await db
    .selectFrom("download_history")
    .select((eb) => eb.fn.countAll().as("count"))
    .where("id", "!=", dh.id)
    .where("failed", "=", false)
    .where("completed_at", "is", null)
    .where((eb) =>
      dh.episodeId != null
        ? eb("episode_id", "=", dh.episodeId)
        : eb.and([
            dh.mediaId == null
              ? eb("media_id", "is", null)
              : eb("media_id", "=", dh.mediaId),
            eb("episode_id", "is", null),
          ]),
    )
    .executeTakeFirstOrThrow();
  if (Number(otherPending) > 0) return;

  if (dh.episodeId != null) {
    const episodeStatus = await reopenedStatus({
      mediaId: dh.mediaId,
      episodeId: dh.episodeId,
    });
    await db
      .updateTable("library_episodes")
      .set({ status: episodeStatus })
      .where("id", "=", dh.episodeId)
      .where("status", "=", "downloading")
      .execute();
    await db
      .updateTable("library_episodes")
      .set({ status: "downloaded" })
      .where("id", "=", dh.episodeId)
      .where("status", "=", "upgrading")
      .execute();
  } else if (dh.mediaId != null) {
    const mediaStatus = await reopenedStatus({
      mediaId: dh.mediaId,
      episodeId: null,
    });
    await touch(db, "library_media")
      .set({ status: mediaStatus })
      .where("id", "=", dh.mediaId)
      .where("status", "=", "downloading")
      .execute();
    await touch(db, "library_media")
      .set({ status: "downloaded" })
      .where("id", "=", dh.mediaId)
      .where("status", "=", "upgrading")
      .execute();
  }
}

/** DB half of a completion. */
async function applyCompletionTransition(dh: DownloadRef): Promise<void> {
  const completedAt = new Date();
  await db
    .updateTable("download_history")
    .set({ completed_at: completedAt })
    .where("id", "=", dh.id)
    .returning("id")
    .executeTakeFirstOrThrow();

  if (dh.episodeId != null) {
    await db
      .updateTable("library_episodes")
      .set({
        status: "downloaded",
        downloaded_at: completedAt,
        search_attempts: 0,
      })
      .where("id", "=", dh.episodeId)
      .returning("id")
      .executeTakeFirstOrThrow();
  } else if (dh.mediaId != null) {
    await touch(db, "library_media")
      .set({ status: "downloaded", search_attempts: 0 })
      .where("id", "=", dh.mediaId)
      .returning("id")
      .executeTakeFirstOrThrow();
  }
}

/** Finish a download: transition, notify listeners and requester, schedule post-processing. */
export async function completeDownload(
  dh: DownloadRef,
  effects: OutcomeEffects = productionOutcomeEffects,
): Promise<number> {
  await applyCompletionTransition(dh);

  if (dh.mediaId != null) {
    effects.libraryChanged(dh.mediaId);
    // Reads the status written above, so it must run after the transition; a failure must not stop post-processing being queued.
    await effects
      .requestAvailable(dh.mediaId)
      .catch((e) =>
        console.warn(
          `[downloadOutcome] request availability check failed media=${dh.mediaId}:`,
          e,
        ),
      );
  }

  // Scheduling failure must not undo the transition (reconcile skips completed rows), so persist the reason.
  try {
    await enqueuePostProcess(dh.id);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn(
      `[downloadOutcome] failed to queue post-process dh=${dh.id}:`,
      e,
    );
    await db
      .updateTable("download_history")
      .set({ post_process_error: `could not queue post-processing: ${msg}` })
      .where("id", "=", dh.id)
      .returning("id")
      .executeTakeFirstOrThrow()
      .catch(() => {});
  }
  return dh.id;
}

/** Complete the newest pending row for a hash, else re-queue the newest completed one (recovery for a file that never landed). */
export async function completeDownloadByHash(
  hash: string,
  effects: OutcomeEffects = productionOutcomeEffects,
): Promise<number | null> {
  const normalizedHash = hash.toLowerCase().trim();
  if (!normalizedHash) return null;

  const pendingRow = await db
    .selectFrom("download_history")
    .selectAll()
    .where("torrent_hash", "=", normalizedHash)
    .where("completed_at", "is", null)
    .where("failed", "=", false)
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  if (pendingRow) return completeDownload(camelRow(pendingRow), effects);

  const completedRow = await db
    .selectFrom("download_history")
    .selectAll()
    .where("torrent_hash", "=", normalizedHash)
    .where("failed", "=", false)
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!completedRow) return null;
  const completed = camelRow(completedRow);
  // A kept row whose library item was removed only seeds; there is nothing to import.
  if (completed.mediaId == null && completed.bookEditionId == null) return null;

  // force: a retained completed job with the same id would make the add a no-op.
  await enqueuePostProcess(completed.id, { force: true });
  return completed.id;
}

/** Mark a download failed and unblock the item if nothing else is in flight. */
export async function failDownload(
  dh: DownloadRef,
  reason: string,
  effects: OutcomeEffects = productionOutcomeEffects,
): Promise<void> {
  await db
    .updateTable("download_history")
    .set({ failed: true, fail_reason: reason })
    .where("id", "=", dh.id)
    .returning("id")
    .executeTakeFirstOrThrow();
  await revertToWantedIfNoActiveGrabs(dh, effects);
  if (dh.mediaId != null) {
    effects.libraryChanged(dh.mediaId);
    try {
      await effects.downloadFailed({
        mediaId: dh.mediaId,
        downloadHistoryId: dh.id,
        episodeId: dh.episodeId,
        reason,
      });
    } catch (e) {
      console.warn("[downloadOutcome] download-failed notification failed:", e);
    }
  }
  if (dh.bookEditionId != null) {
    try {
      await effects.importFailed({
        downloadHistoryId: dh.id,
        reason,
        mediaId: null,
        episodeId: null,
        bookEditionId: dh.bookEditionId,
        isUpgrade: dh.isUpgrade ?? false,
      });
    } catch (e) {
      console.warn("[downloadOutcome] book download-failed notice failed:", e);
    }
  }
}

/** Attach an existing client torrent to a row; one already complete gets a full completion. */
export async function adoptDownload(ctx: {
  dh: DownloadRef;
  torrentHash: string;
  completed: boolean;
  isUpgrade?: boolean;
  effects?: OutcomeEffects;
}): Promise<void> {
  const { dh, torrentHash, completed, isUpgrade } = ctx;
  const effects = ctx.effects ?? productionOutcomeEffects;

  await db
    .updateTable("download_history")
    .set({
      torrent_hash: torrentHash,
      failed: false,
      fail_reason: null,
      // The user added this torrent; Rawkoon imports it but never removes it.
      seed_released_at: new Date(),
      seed_release_reason: "adopted",
    })
    .where("id", "=", dh.id)
    .returning("id")
    .executeTakeFirstOrThrow();

  if (completed) {
    await completeDownload(dh, effects);
    return;
  }

  const nextStatus = isUpgrade ? "upgrading" : "downloading";
  if (dh.bookEditionId != null) {
    const edition = await touch(db, "book_editions")
      .set({ status: nextStatus, search_attempts: 0 })
      .where("id", "=", dh.bookEditionId)
      .returning("book_id")
      .executeTakeFirstOrThrow();
    effects.bookChanged(edition.book_id);
  } else if (dh.episodeId != null) {
    await db
      .updateTable("library_episodes")
      .set({ status: nextStatus, search_attempts: 0 })
      .where("id", "=", dh.episodeId)
      .returning("id")
      .executeTakeFirstOrThrow();
  } else if (dh.mediaId != null) {
    await touch(db, "library_media")
      .set({ status: nextStatus, search_attempts: 0 })
      .where("id", "=", dh.mediaId)
      .returning("id")
      .executeTakeFirstOrThrow();
  }
}

/** Hyphens, not colons: BullMQ rejects custom job ids containing `:`. */
export function postProcessJobId(
  downloadHistoryId: number,
  opts: { force?: boolean; nowMs?: number } = {},
): string {
  const base = `post-process-${downloadHistoryId}`;
  return opts.force ? `${base}-${opts.nowMs ?? Date.now()}` : base;
}

/** Schedule post-processing; `force` bypasses the dedupe id, which a retained completed job would turn into a silent no-op. */
export async function enqueuePostProcess(
  downloadHistoryId: number,
  opts: { force?: boolean } = {},
): Promise<boolean> {
  const settings = await db
    .selectFrom("media_settings")
    .select("post_processing_enabled")
    .where("id", "=", 1)
    .executeTakeFirst();
  if (!settings?.post_processing_enabled) return false;

  const jobId = postProcessJobId(downloadHistoryId, opts);

  // Lazy: queueService opens redis at import time, which DB-only consumers and tests must not trigger.
  const { addJob, POST_PROCESS_JOB_NAME, QUEUE_NAMES } = await import(
    "@rawkoon/api/services/queueService"
  );

  await addJob(
    QUEUE_NAMES.LIBRARY_POST_PROCESS,
    POST_PROCESS_JOB_NAME,
    { downloadHistoryId },
    { jobId },
  );
  return true;
}

export { finishPostProcess } from "@rawkoon/api/services/downloads/downloadOutcomePostProcess";
