import { stat } from "node:fs/promises";

import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
import { applyAfterImportAction } from "@rawkoon/api/services/downloadClient/afterImport";
import { resolveActiveAdapter } from "@rawkoon/api/services/downloadClient/registry";
import { emitBookUpdate } from "@rawkoon/api/services/libraryEvents";
import { notifyBookRequestAvailable } from "@rawkoon/api/services/mediaRequests";
import type { PostProcessOutcome } from "@rawkoon/api/services/postProcessor/postProcessOutcome";
import { postProcessBook } from "@rawkoon/api/services/postProcessor/postProcessorBookImport";
import { rescanBookEdition } from "@rawkoon/api/services/postProcessor/postProcessorBookRescan";
import {
  isFullyReadable,
  resolveTorrentContentPath,
} from "@rawkoon/api/services/postProcessor/postProcessorHelpers";
import { remapPath } from "@rawkoon/api/utils/medias/mediainfoScanner";

/** The row a book post-process needs, loaded once by `finishPostProcess`. */
export type BookPostProcessRow = {
  id: number;
  bookEditionId: number | null;
  torrentHash: string | null;
  releaseTitle: string;
  failed: boolean;
  completedAt: Date | null;
  isUpgrade: boolean;
};

/**
 * Pre-scan: are the files already in the library?
 *
 * The counterpart of the pre-scan in postProcessorSingle, and the reason a
 * re-grab after a deleted-and-re-added book used to dead-end: the file was
 * already on disk, but nothing looked before asking the download client.
 * Returns a result when the download needs no import, null to carry on.
 */
async function adoptExistingFiles(
  downloadHistoryId: number,
  editionId: number,
): Promise<PostProcessOutcome | null> {
  const existing = await db
    .selectFrom("book_files")
    .select("file_path as filePath")
    .where("edition_id", "=", editionId)
    .execute();
  for (const file of existing) {
    try {
      await stat(file.filePath);
    } catch {
      continue;
    }
    // Another grab already imported this edition's file. Success, but a
    // losing-duplicate skip — not a fresh import. Record why in
    // postProcessSkipReason (never postProcessError) so the "downloaded"
    // notification is suppressed. The rescan branch below, which registers
    // genuinely new files, stays a real import. Written here rather than by
    // finishPostProcess because the request notice below can throw first.
    await touch(db, "book_editions")
      .set({ status: "downloaded" })
      .where("id", "=", editionId)
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .updateTable("download_history")
      .set({
        post_process_destination_path: file.filePath,
        post_process_error: null,
        post_process_skip_reason: "duplicate-already-imported",
      })
      .where("id", "=", downloadHistoryId)
      .returning("id")
      .executeTakeFirstOrThrow();
    const ed = await db
      .selectFrom("book_editions")
      .select("book_id as bookId")
      .where("id", "=", editionId)
      .executeTakeFirst();
    if (ed) {
      emitBookUpdate(ed.bookId);
      await notifyBookRequestAvailable(ed.bookId);
    }
    return {
      success: true,
      destinationPath: file.filePath,
      skipped: true,
      skipReason: "duplicate-already-imported",
    };
  }

  // No rows, or every row's file is gone: the files may still be on disk from
  // an earlier import whose rows were removed with the book. Adopting them
  // costs a couple of stat calls on a fresh grab, where the directory does
  // not exist yet and the scan finds nothing.
  const rescan = await rescanBookEdition(editionId);
  if (rescan.registered > 0 && rescan.directory) {
    return { success: true, destinationPath: rescan.directory };
  }
  return null;
}

/**
 * Entry point used by the post-process job. Resolves the completed torrent's
 * content path from the download client, then imports it.
 *
 * Returns the same shape as postProcessorSingle.postProcess so
 * downloadOutcome.finishPostProcess can dispatch on the download_history row's
 * foreign key without special-casing the result.
 */
export async function postProcessBookDownload(
  dh: BookPostProcessRow,
): Promise<PostProcessOutcome> {
  const downloadHistoryId = dh.id;
  const settingsRow = await db
    .selectFrom("media_settings")
    .selectAll()
    .where("id", "=", 1)
    .executeTakeFirst();
  const settings = settingsRow ? camelRow(settingsRow) : null;

  if (!dh.bookEditionId) {
    return {
      success: false,
      reason: "Download history or book edition not found",
    };
  }
  if (dh.failed || !dh.completedAt) {
    return { success: false, reason: "Download not completed" };
  }
  if (!settings?.postProcessingEnabled) {
    return { success: false, reason: "Post-processing disabled" };
  }

  // Skipped for upgrades, where the file being replaced is still present and
  // would short-circuit the very import that is meant to replace it.
  if (!dh.isUpgrade) {
    const adopted = await adoptExistingFiles(
      downloadHistoryId,
      dh.bookEditionId,
    );
    if (adopted) return adopted;
  }

  const hash = dh.torrentHash?.trim();
  if (!hash) return { success: false, reason: "Torrent hash unknown" };

  const active = await resolveActiveAdapter();
  if (!active) {
    return { success: false, reason: "Download client not configured" };
  }

  const tor = await active.adapter.getTorrent(hash);
  if (!tor) {
    return { success: false, reason: "Torrent not found in download client" };
  }

  const contentBase = resolveTorrentContentPath(
    tor.contentPath,
    tor.savePath,
    tor.name,
  );
  if (!contentBase) {
    return { success: false, reason: "Could not resolve torrent content path" };
  }

  const contentRoot = remapPath(contentBase);
  const result = await postProcessBook({
    editionId: dh.bookEditionId,
    contentPath: contentRoot,
    releaseTitle: dh.releaseTitle,
    fileOperation: settings.fileOperation === "move" ? "move" : "hardlink",
    isUpgrade: dh.isUpgrade,
  });

  if (result.error || !result.destinationPath) {
    // Only an empty import from a readable tree is the release's fault.
    if (result.rejectKind && !(await isFullyReadable(contentRoot))) {
      return {
        success: false,
        reason:
          "Download content is missing or unreadable — check path mappings and permissions",
      };
    }
    return {
      success: false,
      reason: result.error ?? "Import produced no files",
      ...(result.rejectKind ? { rejectKind: result.rejectKind } : {}),
    };
  }
  if (result.skipped.length > 0) {
    console.warn(
      `[postProcessBook] dh#${downloadHistoryId} skipped ${result.skipped.length} file(s): ${result.skipped.join("; ")}`,
    );
  }
  // Seeding clients keep book torrents; a debrid client has nothing left to seed.
  if (active.adapter.type === "rdtclient") {
    await applyAfterImportAction(
      active.adapter,
      hash,
      result.skipped.length === 0 ? "removeWithData" : "keep",
      "postProcessBook",
    );
  }
  return { success: true, destinationPath: result.destinationPath };
}
