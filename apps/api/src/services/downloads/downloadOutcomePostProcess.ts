import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
import {
  type OutcomeEffects,
  productionOutcomeEffects,
} from "@rawkoon/api/services/downloads/outcomeEffects";
import { postProcess } from "@rawkoon/api/services/postProcessor/postProcessorSingle";
import { postProcessBookDownload } from "@rawkoon/api/services/postProcessor/postProcessorBookDownload";
import type { PostProcessOutcome } from "@rawkoon/api/services/postProcessor/postProcessOutcome";
import type { MediaPostProcessRow } from "@rawkoon/api/services/postProcessor/postProcessorSingle";

/**
 * Completion already marked the title downloaded; a rejected import left no
 * file, so send it back to wanted for search to pick another release. An
 * upgrade keeps its status — the file it was replacing is still there.
 */
async function revertRejectedImport(
  dh: {
    mediaId: number | null;
    episodeId: number | null;
    bookEditionId: number | null;
  },
  isUpgrade: boolean,
): Promise<void> {
  if (isUpgrade) return;
  if (dh.bookEditionId != null) {
    await touch(db, "book_editions")
      .set({ status: "wanted" })
      .where("id", "=", dh.bookEditionId)
      .where("status", "=", "downloaded")
      .execute();
    return;
  }
  if (dh.episodeId != null) {
    await db
      .updateTable("library_episodes")
      .set({ status: "wanted" })
      .where("id", "=", dh.episodeId)
      .where("status", "=", "downloaded")
      .execute();
    return;
  }
  // Movie or season pack: undo the status the completion transition writes.
  if (dh.mediaId != null) {
    await touch(db, "library_media")
      .set({ status: "wanted" })
      .where("id", "=", dh.mediaId)
      .where("status", "=", "downloaded")
      .execute();
  }
}

function rejectableFrom(
  id: number,
  dh: {
    mediaId: number | null;
    episodeId: number | null;
    bookEditionId: number | null;
    isUpgrade: boolean;
    torrentHash: string | null;
    releaseTitle: string;
    indexer: string | null;
  },
) {
  return {
    id,
    mediaId: dh.mediaId,
    episodeId: dh.episodeId,
    bookEditionId: dh.bookEditionId,
    isUpgrade: dh.isUpgrade,
    torrentHash: dh.torrentHash,
    releaseTitle: dh.releaseTitle,
    indexer: dh.indexer,
  };
}

/** The download row with its library media and episode, as `include` loaded them. */
async function loadMediaPostProcessRow(
  id: number,
): Promise<MediaPostProcessRow | null> {
  const row = await db
    .selectFrom("download_history")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row) return null;
  const media =
    row.media_id == null
      ? undefined
      : await db
          .selectFrom("library_media")
          .selectAll()
          .where("id", "=", row.media_id)
          .executeTakeFirst();
  const episode =
    row.episode_id == null
      ? undefined
      : await db
          .selectFrom("library_episodes")
          .selectAll()
          .where("id", "=", row.episode_id)
          .executeTakeFirst();
  return {
    ...camelRow(row),
    media: media ? camelRow(media) : null,
    episode: episode ? camelRow(episode) : null,
  };
}

/**
 * The post-process job body: place the download into the library, then record
 * what happened.
 *
 * Never throws for a business failure — the reason is persisted on the row and
 * reported to admins, because a failed placement is a state the UI must show,
 * not a lost job.
 */
export async function finishPostProcess(
  downloadHistoryId: number,
  effects: OutcomeEffects = productionOutcomeEffects,
): Promise<PostProcessOutcome> {
  let mediaId: number | null | undefined;
  let bookEditionId: number | null | undefined;
  let isUpgrade = false;
  let episodeId: number | null | undefined;
  try {
    const dh = await loadMediaPostProcessRow(downloadHistoryId);
    mediaId = dh?.mediaId;
    bookEditionId = dh?.bookEditionId;
    episodeId = dh?.episodeId;
    const season = dh?.season;
    isUpgrade = dh?.isUpgrade ?? false;

    // Its library item was removed: the row only seeds now, there is nothing to import.
    if (dh && dh.mediaId == null && dh.bookEditionId == null) {
      return {
        success: true,
        destinationPath: "",
        skipped: true,
        skipReason: "library-item-removed",
      };
    }

    if (dh?.torrentHash) {
      const [
        { findBlockedFileInTorrent, rejectRelease },
        { resolveActiveAdapter },
      ] = await Promise.all([
        import("@rawkoon/api/services/downloads/downloadJanitor"),
        import("@rawkoon/api/services/downloadClient/registry"),
      ]);
      const [active, blockSettings] = await Promise.all([
        resolveActiveAdapter(),
        db
          .selectFrom("media_settings")
          .select("blocked_extensions")
          .where("id", "=", 1)
          .executeTakeFirst(),
      ]);
      const bad = active
        ? await findBlockedFileInTorrent(
            dh.torrentHash,
            blockSettings?.blocked_extensions ?? [],
            active.adapter,
          )
        : null;
      if (bad) {
        const reason = `blocked file type: ${bad}`;
        await db
          .updateTable("download_history")
          .set({ post_process_error: reason })
          .where("id", "=", downloadHistoryId)
          .returning("id")
          .executeTakeFirstOrThrow();
        await rejectRelease(
          rejectableFrom(downloadHistoryId, dh),
          "malware",
          reason,
        );
        await revertRejectedImport(dh, isUpgrade);
        return { success: false, reason };
      }
    }

    // A row is either a media grab or a book grab (enforced by
    // ck_download_history_single_target), so the foreign key IS the dispatch.
    const result: PostProcessOutcome = !dh
      ? { success: false, reason: "Download history or media not found" }
      : dh.bookEditionId != null
        ? await postProcessBookDownload(dh)
        : await postProcess(dh);

    if (!result.success) {
      await db
        .updateTable("download_history")
        .set({ post_process_error: result.reason })
        .where("id", "=", downloadHistoryId)
        .returning("id")
        .executeTakeFirstOrThrow();
      if (result.rejectKind && dh) {
        const { rejectRelease } = await import(
          "@rawkoon/api/services/downloads/downloadJanitor"
        );
        // rejectRelease notifies admins, for media and book rows alike.
        await rejectRelease(
          rejectableFrom(downloadHistoryId, dh),
          "import_rejected",
          result.reason,
        );
        await revertRejectedImport(dh, isUpgrade);
        return result;
      }
      if (mediaId != null) effects.libraryChanged(mediaId);
      await effects.importFailed({
        downloadHistoryId,
        reason: result.reason,
        mediaId,
        episodeId,
        bookEditionId,
        isUpgrade,
      });
      return result;
    }

    // A skip is a success that imported nothing (the file was already placed by
    // another grab). Record the reason and DON'T fire the "downloaded" notice;
    // clear it on a real import so a later genuine grab resets the state.
    const skipReason = result.skipped ? (result.skipReason ?? null) : null;
    await db
      .updateTable("download_history")
      .set({
        post_process_destination_path: result.destinationPath,
        post_process_error: result.partialError ?? null,
        post_process_skip_reason: skipReason,
      })
      .where("id", "=", downloadHistoryId)
      .returning("id")
      .executeTakeFirstOrThrow();
    if (mediaId != null) {
      effects.libraryChanged(mediaId);
      // Pack and episode imports mark episodes downloaded only now, after
      // completion already ran this check, so run it again.
      await effects
        .requestAvailable(mediaId)
        .catch((e) =>
          console.warn(
            `[downloadOutcome] request availability check failed dh=${downloadHistoryId}:`,
            e,
          ),
        );
      if (!result.skipped) {
        const packEpisodeCount = result.episodeCount;
        if (!isUpgrade) {
          // A live-client event must never fail the import it reports.
          await effects
            .importLanded({
              mediaId,
              episodeId,
              season,
              episodeCount: packEpisodeCount,
            })
            .catch((e) =>
              console.warn(
                `[downloadOutcome] landed event failed dh=${downloadHistoryId}:`,
                e,
              ),
            );
        }
        await effects.mediaDownloaded({
          mediaId,
          downloadHistoryId,
          episodeId,
          season,
          episodeCount: packEpisodeCount,
          isUpgrade,
        });
      } else {
        // The grab whose file is already in place would otherwise stay "Grabbed" forever.
        await effects
          .mediaDownloaded({
            mediaId,
            downloadHistoryId,
            episodeId,
            season,
            episodeCount: undefined,
            isUpgrade,
            quiet: true,
          })
          .catch((e) =>
            console.warn(
              `[downloadOutcome] skip notice failed dh=${downloadHistoryId}:`,
              e,
            ),
          );
      }
    }
    if (bookEditionId != null) {
      await effects.bookDownloaded(
        bookEditionId,
        isUpgrade,
        downloadHistoryId,
        result.skipped,
      );
    }
    if (dh?.torrentHash) {
      await effects
        .seedReleaseCheck(dh.torrentHash)
        .catch((e) =>
          console.warn(
            `[downloadOutcome] seed release check failed dh=${downloadHistoryId}:`,
            e,
          ),
        );
    }
    await effects.libraryScan();
    return result;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn(
      `[downloadOutcome] post-process failed dh=${downloadHistoryId}:`,
      e,
    );
    try {
      await db
        .updateTable("download_history")
        .set({ post_process_error: msg })
        .where("id", "=", downloadHistoryId)
        .returning("id")
        .executeTakeFirstOrThrow();
      await effects.importFailed({
        downloadHistoryId,
        reason: msg,
        mediaId,
        episodeId,
        bookEditionId,
        isUpgrade,
      });
    } catch (persistError) {
      console.warn(
        `[downloadOutcome] failed to persist postProcessError dh=${downloadHistoryId}:`,
        persistError,
      );
    }
    return { success: false, reason: msg };
  }
}
