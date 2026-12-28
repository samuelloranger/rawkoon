import { stat as statFile } from "node:fs/promises";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow, jsonb, toColumns } from "@rawkoon/api/db/rows";
import type { JsonArray } from "@rawkoon/api/db/types";
import { touch } from "@rawkoon/api/db/touch";
import {
  scanMediaInfo,
  remapPath,
} from "@rawkoon/api/utils/medias/mediainfoScanner";
import {
  fileUnchanged,
  fingerprintDbFields,
  fingerprintFromStats,
  mapPool,
} from "@rawkoon/api/utils/medias/fileFingerprint";
import { parseFilenameMetadata } from "@rawkoon/api/utils/medias/filenameParser";
import { missingAudioFields } from "@rawkoon/api/utils/medias/audioFields";
import { enqueuePostProcess } from "@rawkoon/api/services/downloads/downloadOutcome";
import { resolveActiveAdapter } from "@rawkoon/api/services/downloadClient/registry";
import { reconcilePendingDownloads } from "@rawkoon/api/workers/checkDownloadCompletion";
import { withKeyedLock } from "@rawkoon/api/utils/keyedLock";
import {
  discoverMovieFiles,
  discoverShowEpisodes,
} from "@rawkoon/api/services/library/rescanDiscovery";
import {
  renameFilesToTemplate,
  type FreshFileMeta,
} from "@rawkoon/api/services/library/rescanRename";
import { PERF_TIMING_ENABLED } from "@rawkoon/api/services/perf/perfStore";

export type RescanResult = {
  rescanned: number; // files whose MediaInfo was updated
  skipped: number; // unchanged files (fingerprint match) — MediaInfo not re-run
  failed: number; // files that exist on disk but MediaInfo failed to read
  deleted: number; // stale MediaFile records removed (file gone from disk)
  imported: number; // files discovered in library dir and newly tracked
  renamed: number; // files renamed on disk to match the configured template
  requeued: number; // post-process jobs queued (file in downloads, not yet hardlinked)
  episodesReset: number; // LibraryEpisode rows reset to "wanted"
  mediaReset: boolean; // whether LibraryMedia.status was reset to "wanted"
  pendingReconciled: {
    completed: number;
    failed: number;
    missing: number;
  };
};

const SCAN_CONCURRENCY = 4;
const DB_WRITE_CONCURRENCY = 8;

export async function rescanLibraryItem(
  mediaId: number,
): Promise<RescanResult | null> {
  // Serialize concurrent rescans of the same item so the file-rename step
  // can't have two runs pass the overwrite guard and clobber each other.
  return withKeyedLock(`rescan:${mediaId}`, () => {
    if (!PERF_TIMING_ENABLED) return rescanLibraryItemInner(mediaId);
    // Perf-baseline: wall-clock the library rescan (readdir walk + MediaInfo),
    // logged like scheduledTasksWorker.ts. No-op unless the flag is set.
    const startedAt = Date.now();
    return rescanLibraryItemInner(mediaId).finally(() => {
      console.log(
        `[perf] rescanLibraryItem(${mediaId}) completed in ${Date.now() - startedAt}ms`,
      );
    });
  });
}

async function rescanLibraryItemInner(
  mediaId: number,
): Promise<RescanResult | null> {
  const mediaRow = await db
    .selectFrom("library_media")
    .selectAll()
    .where("id", "=", mediaId)
    .executeTakeFirst();
  if (!mediaRow) return null;
  const media = camelRow(mediaRow);
  const completedDhs = await db
    .selectFrom("download_history")
    .select(["id", "torrent_hash as torrentHash", "episode_id as episodeId"])
    .where("media_id", "=", mediaId)
    .where("failed", "=", false)
    .where("completed_at", "is not", null)
    .execute();

  // ── Step 0: Reconcile pending rows against the active download client ──
  // If the item is stuck in "downloading" because the torrent was deleted or
  // errored out, mark the download_history failed and revert status so the
  // rescan can re-evaluate from "wanted". Missing torrents are treated as
  // failed to unstick the UI.
  const pendingDhs = await db
    .selectFrom("download_history")
    .select([
      "id",
      "media_id as mediaId",
      "episode_id as episodeId",
      "torrent_hash as torrentHash",
      "release_title as releaseTitle",
      "indexer",
    ])
    .where("media_id", "=", mediaId)
    .where("completed_at", "is", null)
    .where("failed", "=", false)
    .execute();
  const pendingReconciled = await reconcilePendingDownloads(pendingDhs, {
    treatMissingAsFailed: true,
  });

  const mediaSettingsRow = await db
    .selectFrom("media_settings")
    .selectAll()
    .where("id", "=", 1)
    .executeTakeFirst();
  const mediaSettings = mediaSettingsRow ? camelRow(mediaSettingsRow) : null;

  let imported = 0;
  let renamed = 0;

  // ── Step 1: Process existing MediaFile records ────────────────────────────────
  // Update MediaInfo for valid files; delete records for files gone from disk.
  // Skip MediaInfo when size+mtime fingerprint matches the last scan.
  const allFiles = (
    await db
      .selectFrom("media_files")
      .selectAll()
      .where("media_id", "=", mediaId)
      .execute()
  ).map(camelRow);
  const trackedPaths = new Set(allFiles.map((f) => f.filePath));
  // A file mid re-encode may be briefly absent (renamed aside during a cross-device swap); leave it to the pipeline.
  const transcoding = new Set(
    (
      await db
        .selectFrom("transcode_jobs")
        .select("media_file_id as mediaFileId")
        .where("status", "=", "running")
        .where(
          "media_file_id",
          "in",
          allFiles.map((f) => f.id),
        )
        .execute()
    ).map((j) => j.mediaFileId),
  );
  const files = allFiles.filter((f) => !transcoding.has(f.id));

  const toDeleteIds: number[] = [];
  const toUpdateOps: Array<() => Promise<unknown>> = [];
  let rescanned = 0;
  let skipped = 0;
  let failed = 0;
  const validEpisodeIds = new Set<number>();
  let hasValidFile = transcoding.size > 0;
  for (const f of allFiles)
    if (transcoding.has(f.id) && f.episodeId) validEpisodeIds.add(f.episodeId);
  // Fresh MediaInfo per file, so Step 1c (rename) sees post-rescan values.
  const freshMeta = new Map<number, FreshFileMeta>();

  await mapPool(files, SCAN_CONCURRENCY, async (file) => {
    const mapped = remapPath(file.filePath);
    let st;
    try {
      st = await statFile(mapped, { bigint: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        // EIO/EACCES on a flaky mount says nothing about the file; keep the row and the "downloaded" status.
        hasValidFile = true;
        if (file.episodeId != null) validEpisodeIds.add(file.episodeId);
        failed++;
        return;
      }
      toDeleteIds.push(file.id);
      return;
    }
    if (!st.isFile()) {
      toDeleteIds.push(file.id);
      return;
    }

    const fp = fingerprintFromStats(st);
    hasValidFile = true;
    if (file.episodeId != null) validEpisodeIds.add(file.episodeId);

    if (
      fileUnchanged(
        {
          sizeBytes: file.sizeBytes,
          fileMtimeMs: file.fileMtimeMs,
        },
        fp,
      )
    ) {
      freshMeta.set(file.id, {
        resolution: file.resolution,
        source: file.source,
        videoCodec: file.videoCodec,
      });
      // Backfill inode columns if an older row only has mtime/size, and audio
      // fields an earlier scan stored tracks for but never derived.
      const audioGaps = missingAudioFields(file);
      if (
        file.fileDev == null ||
        file.fileIno == null ||
        Object.keys(audioGaps).length > 0
      ) {
        toUpdateOps.push(() =>
          db
            .updateTable("media_files")
            .set(toColumns({ ...fingerprintDbFields(fp), ...audioGaps }))
            .where("id", "=", file.id)
            .returning("id")
            .executeTakeFirstOrThrow(),
        );
      }
      skipped++;
      return;
    }

    const mi = await scanMediaInfo(file.filePath);
    if (!mi) {
      // File is on disk but MediaInfo can't read it (corrupt / unsupported format)
      failed++;
      // Still persist fingerprint so the next pass can skip a doomed re-scan
      // only after a successful MediaInfo — keep failed files eligible to retry.
      return;
    }

    const fnData = parseFilenameMetadata(file.fileName);
    freshMeta.set(file.id, {
      resolution: mi.resolution ?? fnData.resolution,
      source: mi.source ?? fnData.source,
      videoCodec: mi.videoCodec,
    });
    toUpdateOps.push(() =>
      db
        .updateTable("media_files")
        .set(
          toColumns({
            ...fingerprintDbFields(fp),
            durationSecs: mi.durationSecs,
            releaseGroup: file.releaseGroup ?? mi.releaseGroup,
            videoCodec: mi.videoCodec,
            videoProfile: mi.videoProfile,
            width: mi.width,
            height: mi.height,
            frameRate: mi.frameRate,
            bitDepth: mi.bitDepth,
            videoBitrate: mi.videoBitrate,
            hdrFormat: mi.hdrFormat ?? fnData.hdrFormat,
            resolution: mi.resolution ?? fnData.resolution,
            source: mi.source ?? fnData.source,
            audioTracks: jsonb(mi.audioTracks as JsonArray),
            subtitleTracks: jsonb(mi.subtitleTracks as JsonArray),
            // The file changed, so its tags follow the fresh tracks (as the
            // reindex job does); the format is only filled where missing.
            ...missingAudioFields({
              audioTracks: mi.audioTracks,
              languageTags: [],
              audioFormat: file.audioFormat,
            }),
            scannedAt: new Date(),
          }),
        )
        .where("id", "=", file.id)
        .returning("id")
        .executeTakeFirstOrThrow(),
    );
    rescanned++;
  });

  const deleted = toDeleteIds.length;
  if (toDeleteIds.length > 0) {
    await db
      .deleteFrom("media_files")
      .where("id", "in", toDeleteIds)
      .executeTakeFirstOrThrow();
  }
  await mapPool(toUpdateOps, DB_WRITE_CONCURRENCY, (op) => op());

  // ── Step 1b: Discovery — scan library dir for untracked video files ────────
  // Walk the configured movies/shows library path and insert a media_files row
  // for any video file whose name contains this item's title and year as whole
  // words and that no library item tracks yet. Updates status to "downloaded"
  // if it was "wanted".
  imported += await discoverMovieFiles({
    media,
    mediaSettings,
    mediaId,
    trackedPaths,
  });

  // ── Step 1b (shows): Discovery — scan the show dir for untracked episode files ─
  // Walk the configured shows library path for directories that fuzzy-match this
  // show's title, then match each untracked video file to a LibraryEpisode by its
  // SxxExx and insert a media_files row. Mirrors the movie discovery above; needed
  // because a mislinked/failed post-process can leave real episode files on disk
  // that never got tracked (e.g. an EEXIST collision).
  imported += await discoverShowEpisodes({
    media,
    mediaSettings,
    mediaId,
    trackedPaths,
    validEpisodeIds,
  });
  if (imported > 0) {
    // Newly tracked files can complete a title whose request is waiting.
    const { recheckRequestAvailable } = await import(
      "@rawkoon/api/services/mediaRequestNotifications"
    );
    await recheckRequestAvailable(mediaId);
  }

  // ── Step 1c: Rename — rename files that don't match the configured template ─
  // Skipped when fileOperation is "none" (manual placement) or when a download
  // is in progress (the post-processor will rename after hardlinking).
  renamed += await renameFilesToTemplate({
    media,
    mediaSettings,
    mediaId,
    files,
    toDeleteIds,
    freshMeta,
  });

  // ── Step 2: re-queue post-processing for completed client downloads ────
  // Handles the case where a torrent finished downloading but the hardlink/move
  // step was missed. Only fires if the torrent is still present in the client
  // in a completed state, so intentionally-deleted torrents are never re-queued.
  let requeued = 0;
  const torrentDhs = completedDhs.filter((dh) => dh.torrentHash);

  if (torrentDhs.length > 0) {
    const completeHashes = new Set<string>();
    try {
      const active = await resolveActiveAdapter();
      if (active) {
        const torrents = await active.adapter.listTorrents();
        for (const torrent of torrents) {
          if (torrent.state === "completed" || torrent.progress >= 1)
            completeHashes.add(torrent.hash.toLowerCase());
        }
      }
    } catch {
      // Download client unreachable — skip re-queue.
    }

    for (const dh of torrentDhs) {
      if (!dh.torrentHash) continue;
      if (!completeHashes.has(dh.torrentHash.toLowerCase())) continue;

      // Re-queue only if the target file is actually missing from the library
      const needsRequeue =
        dh.episodeId != null
          ? !validEpisodeIds.has(dh.episodeId)
          : !hasValidFile;

      if (needsRequeue) {
        // force: recovery for a file that never landed. A retained completed
        // job for this row would otherwise swallow the add while we report it
        // as requeued.
        await enqueuePostProcess(dh.id, { force: true });
        requeued++;
      }
    }
  }

  // ── Step 3: Reconcile statuses ────────────────────────────────────────────────
  // Skip if a post-processing job was just requeued (it completes asynchronously).
  let episodesReset = 0;
  let mediaReset = false;

  // The per-episode reset only touches episodes with no files, so a discovery
  // import (which gives its episode a file) never resets what it just imported.
  // Gate it on `requeued` only — not `imported` — so importing one orphaned
  // episode doesn't leave the show's other missing episodes stuck as
  // downloaded/upgrading.
  if (requeued === 0 && media.type === "show") {
    const result = await db
      .updateTable("library_episodes")
      .set({ status: "wanted", search_attempts: 0, downloaded_at: null })
      .where("media_id", "=", mediaId)
      .where("status", "not in", ["wanted", "skipped"])
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("media_files as f")
              .select("f.id")
              .whereRef("f.episode_id", "=", "library_episodes.id"),
          ),
        ),
      )
      .executeTakeFirstOrThrow();
    episodesReset = Number(result.numUpdatedRows);
  }

  if (imported === 0 && requeued === 0) {
    const { n } = await db
      .selectFrom("media_files")
      .select((eb) => eb.fn.countAll().as("n"))
      .where("media_id", "=", mediaId)
      .executeTakeFirstOrThrow();
    const remainingFiles = Number(n);
    if (
      remainingFiles === 0 &&
      media.status !== "wanted" &&
      media.status !== "skipped"
    ) {
      await touch(db, "library_media")
        .set({ status: "wanted", search_attempts: 0 })
        .where("id", "=", mediaId)
        .returning("id")
        .executeTakeFirstOrThrow();
      mediaReset = true;
    }
  }

  return {
    rescanned,
    skipped,
    failed,
    deleted,
    imported,
    renamed,
    requeued,
    episodesReset,
    mediaReset,
    pendingReconciled,
  };
}
