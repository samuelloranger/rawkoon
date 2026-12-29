import { db } from "@rawkoon/api/db/kysely";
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
      .selectFrom("downloadHistory")
      .select((eb) => eb.fn.countAll().as("count"))
      .where("id", "!=", dh.id)
      .where("failed", "=", false)
      .where("completedAt", "is", null)
      .where("bookEditionId", "=", dh.bookEditionId)
      .executeTakeFirstOrThrow();
    if (Number(otherBookPending) > 0) return;

    await touch(db, "bookEditions")
      .set({ status: "wanted" })
      .where("id", "=", dh.bookEditionId)
      .where("status", "=", "downloading")
      .execute();
    await touch(db, "bookEditions")
      .set({ status: "downloaded" })
      .where("id", "=", dh.bookEditionId)
      .where("status", "=", "upgrading")
      .execute();

    const reverted = await db
      .selectFrom("bookEditions")
      .select("bookId")
      .where("id", "=", dh.bookEditionId)
      .executeTakeFirst();
    if (reverted) effects.bookChanged(reverted.bookId);
    return;
  }

  if (dh.episodeId == null && dh.mediaId == null) return;

  const { count: otherPending } = await db
    .selectFrom("downloadHistory")
    .select((eb) => eb.fn.countAll().as("count"))
    .where("id", "!=", dh.id)
    .where("failed", "=", false)
    .where("completedAt", "is", null)
    .where((eb) =>
      dh.episodeId != null
        ? eb("episodeId", "=", dh.episodeId)
        : eb.and([
            dh.mediaId == null
              ? eb("mediaId", "is", null)
              : eb("mediaId", "=", dh.mediaId),
            eb("episodeId", "is", null),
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
      .updateTable("libraryEpisodes")
      .set({ status: episodeStatus })
      .where("id", "=", dh.episodeId)
      .where("status", "=", "downloading")
      .execute();
    await db
      .updateTable("libraryEpisodes")
      .set({ status: "downloaded" })
      .where("id", "=", dh.episodeId)
      .where("status", "=", "upgrading")
      .execute();
  } else if (dh.mediaId != null) {
    const mediaStatus = await reopenedStatus({
      mediaId: dh.mediaId,
      episodeId: null,
    });
    await touch(db, "libraryMedia")
      .set({ status: mediaStatus })
      .where("id", "=", dh.mediaId)
      .where("status", "=", "downloading")
      .execute();
    await touch(db, "libraryMedia")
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
    .updateTable("downloadHistory")
    .set({ completedAt })
    .where("id", "=", dh.id)
    .returning("id")
    .executeTakeFirstOrThrow();

  if (dh.episodeId != null) {
    await db
      .updateTable("libraryEpisodes")
      .set({
        status: "downloaded",
        downloadedAt: completedAt,
        searchAttempts: 0,
      })
      .where("id", "=", dh.episodeId)
      .returning("id")
      .executeTakeFirstOrThrow();
  } else if (dh.mediaId != null) {
    await touch(db, "libraryMedia")
      .set({ status: "downloaded", searchAttempts: 0 })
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
      .updateTable("downloadHistory")
      .set({ postProcessError: `could not queue post-processing: ${msg}` })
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
    .selectFrom("downloadHistory")
    .selectAll()
    .where("torrentHash", "=", normalizedHash)
    .where("completedAt", "is", null)
    .where("failed", "=", false)
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  if (pendingRow) return completeDownload(pendingRow, effects);

  const completedRow = await db
    .selectFrom("downloadHistory")
    .selectAll()
    .where("torrentHash", "=", normalizedHash)
    .where("failed", "=", false)
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!completedRow) return null;
  const completed = completedRow;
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
    .updateTable("downloadHistory")
    .set({ failed: true, failReason: reason })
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
    .updateTable("downloadHistory")
    .set({
      torrentHash,
      failed: false,
      failReason: null,
      // The user added this torrent; Rawkoon imports it but never removes it.
      seedReleasedAt: new Date(),
      seedReleaseReason: "adopted",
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
    const edition = await touch(db, "bookEditions")
      .set({ status: nextStatus, searchAttempts: 0 })
      .where("id", "=", dh.bookEditionId)
      .returning("bookId")
      .executeTakeFirstOrThrow();
    effects.bookChanged(edition.bookId);
  } else if (dh.episodeId != null) {
    await db
      .updateTable("libraryEpisodes")
      .set({ status: nextStatus, searchAttempts: 0 })
      .where("id", "=", dh.episodeId)
      .returning("id")
      .executeTakeFirstOrThrow();
  } else if (dh.mediaId != null) {
    await touch(db, "libraryMedia")
      .set({ status: nextStatus, searchAttempts: 0 })
      .where("id", "=", dh.mediaId)
      .returning("id")
      .executeTakeFirstOrThrow();
  }
  if (dh.mediaId != null) effects.libraryChanged(dh.mediaId);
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
    .selectFrom("mediaSettings")
    .select("postProcessingEnabled")
    .where("id", "=", 1)
    .executeTakeFirst();
  if (!settings?.postProcessingEnabled) return false;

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
