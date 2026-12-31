import { basename, extname, join, resolve } from "node:path";
import type { PostProcessOutcome } from "@rawkoon/api/services/postProcessor/postProcessOutcome";
import type { Selectable } from "kysely";
import type {
  DownloadHistory,
  LibraryEpisodes,
  LibraryMedia,
} from "@rawkoon/api/db/types";
import { stat, unlink } from "node:fs/promises";

import { db } from "@rawkoon/api/db/kysely";
import { syncAudioLanguageAlert } from "@rawkoon/api/services/libraryAttention/audioLanguageAlert";
import { classifyLanguageTags, type LibraryAudioTrack } from "@rawkoon/shared";
import {
  parseFilenameMetadata,
  parseReleaseGroupFromTitle,
  parseReleaseTitle,
} from "@rawkoon/api/utils/medias/filenameParser";
import {
  scanMediaInfo,
  remapPath,
} from "@rawkoon/api/utils/medias/mediainfoScanner";
import {
  fingerprintDbFields,
  fingerprintFromStats,
} from "@rawkoon/api/utils/medias/fileFingerprint";
import {
  findVideoFile,
  listVideoFilesUnder,
} from "@rawkoon/api/utils/medias/fileIdentifier";
import {
  renderEpisodeTemplate,
  renderMovieTemplate,
  sanitizeFilenamePart,
  sanitizePathTemplateOutput,
} from "@rawkoon/api/utils/medias/fileTemplate";
import { resolveActiveAdapter } from "@rawkoon/api/services/downloadClient/registry";
import {
  isFullyReadable,
  markItemDownloaded,
  mediaFileColumns,
  placeImportFile,
  qualityStringsFromParsed,
  resolveTorrentContentPath,
} from "@rawkoon/api/services/postProcessor/postProcessorHelpers";
import { postProcessSeasonPack } from "@rawkoon/api/services/postProcessor/postProcessorSeasonPack";
import { detachSubtitleSidecars } from "@rawkoon/api/services/library/renameSidecars";
import { importSubtitleSidecars } from "@rawkoon/api/services/library/importSidecars";
import { detachSingleUpgradeTarget } from "@rawkoon/api/services/postProcessor/upgradeSidecars";
import { loadImportSeedRules } from "@rawkoon/api/services/seeding/importSeedRule";
import {
  afterImportAction,
  applyAfterImportAction,
} from "@rawkoon/api/services/downloadClient/afterImport";

/** The row a media post-process needs, loaded once by `finishPostProcess`. */
export type MediaPostProcessRow = Selectable<DownloadHistory> & {
  media: Selectable<LibraryMedia> | null;
  episode: Selectable<LibraryEpisodes> | null;
};

/**
 * After a library torrent completes: hardlink/move into the configured library tree.
 * Returns the outcome; recording it on the row is `finishPostProcess`'s job.
 */
export async function postProcess(
  dh: MediaPostProcessRow,
): Promise<PostProcessOutcome> {
  const downloadHistoryId = dh.id;
  const settings = await db
    .selectFrom("mediaSettings")
    .selectAll()
    .where("id", "=", 1)
    .executeTakeFirst();
  if (!dh.media) {
    return { success: false, reason: "Download history or media not found" };
  }
  if (dh.failed || !dh.completedAt) {
    return { success: false, reason: "Download not completed" };
  }
  if (!settings?.postProcessingEnabled) {
    return { success: false, reason: "Post-processing disabled" };
  }

  // A previous attempt already placed the file; SIGTERM retry must not re-copy.
  if (dh.postProcessDestinationPath) {
    try {
      await stat(dh.postProcessDestinationPath);
      return {
        success: true,
        destinationPath: dh.postProcessDestinationPath,
        skipped: true,
        skipReason: "already-placed",
      };
    } catch {
      // Destination gone — continue and place again.
    }
  }

  const op = settings.fileOperation === "move" ? "move" : "hardlink";

  if (dh.media.type === "movie") {
    if (!settings.moviesLibraryPath?.trim()) {
      return { success: false, reason: "Movies library path not configured" };
    }
  } else if (dh.media.type === "show") {
    if (!settings.showsLibraryPath?.trim()) {
      return { success: false, reason: "Shows library path not configured" };
    }
    // Season pack / intégrale — no episodeId — process all files in the folder
    if (!dh.episode) {
      const active = await resolveActiveAdapter();
      if (!active) {
        return { success: false, reason: "Download client not configured" };
      }
      return postProcessSeasonPack(
        downloadHistoryId,
        {
          id: dh.id,
          media: dh.media!,
          episode: null,
          season: dh.season,
          torrentHash: dh.torrentHash,
          indexer: dh.indexer,
          releaseTitle: dh.releaseTitle,
          qualityParsed: dh.qualityParsed,
          isUpgrade: dh.isUpgrade,
        },
        settings,
        op,
        active.adapter,
      );
    }
  } else {
    return { success: false, reason: "Unknown media type" };
  }

  // ── Pre-scan: check if a MediaFile already exists on disk for this item ──────
  // This handles cases where files were placed manually or by a previous run.
  // If found, register the file without touching the download client.
  // Skipped for upgrade grabs — the old file is still present and should not short-circuit.
  if (!dh.isUpgrade) {
    const episode = dh.episode;
    const mediaId = dh.media.id;
    const existingFiles = await db
      .selectFrom("mediaFiles")
      .select(["id", "filePath"])
      .where((eb) =>
        episode
          ? eb("episodeId", "=", episode.id)
          : eb.and([eb("mediaId", "=", mediaId), eb("episodeId", "is", null)]),
      )
      .execute();
    for (const ef of existingFiles) {
      try {
        await stat(ef.filePath);
        // File is on disk — another grab already imported it. Mark the item
        // downloaded (idempotent) and return WITHOUT hardlinking or creating a
        // MediaFile row. This is a losing-duplicate skip, not a fresh import:
        // report why as a skip (never an error, which drives failure notices)
        // so the "downloaded" notification is suppressed. Rescan idempotency is preserved — a legitimate re-run
        // still finds the same file and re-marks it.
        await markItemDownloaded({ media: dh.media!, episode: dh.episode });
        return {
          success: true,
          destinationPath: ef.filePath,
          skipped: true,
          skipReason: "duplicate-already-imported",
        };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
          console.warn(
            `[postProcess] stat existing file unexpected error (${ef.filePath}):`,
            e,
          );
        }
        // File gone from disk — continue to normal flow
      }
    }
  }

  const hash = dh.torrentHash?.trim();
  if (!hash) {
    return { success: false, reason: "Torrent hash unknown" };
  }

  const active = await resolveActiveAdapter();
  if (!active) {
    return { success: false, reason: "Download client not configured" };
  }

  const tor = await active.adapter.getTorrent(hash);
  if (!tor)
    return { success: false, reason: "Torrent not found in download client" };

  const contentBase = resolveTorrentContentPath(
    tor.contentPath,
    tor.savePath,
    tor.name,
  );
  if (!contentBase) {
    return { success: false, reason: "Could not resolve torrent content path" };
  }

  const contentRoot = remapPath(contentBase);
  const srcVideo = await findVideoFile(contentRoot);
  if (!srcVideo) {
    // Only an empty import from a readable tree is the release's fault.
    if (!(await isFullyReadable(contentRoot))) {
      return {
        success: false,
        reason:
          "Download content is missing or unreadable — check path mappings and permissions",
      };
    }
    return {
      success: false,
      reason: "No video file found",
      rejectKind: "no_content",
    };
  }

  const ext = extname(srcVideo) || ".mkv";
  const q = qualityStringsFromParsed(dh.qualityParsed, dh.releaseTitle);

  const root =
    dh.media.type === "movie"
      ? settings.moviesLibraryPath!.replace(/\/+$/, "")
      : settings.showsLibraryPath!.replace(/\/+$/, "");

  let relativeDest: string;
  if (dh.media.type === "movie") {
    const stem =
      renderMovieTemplate(settings.movieTemplate, {
        title: dh.media.title,
        year: dh.media.year,
        resolution: q.resolution,
        source: q.source,
        codec: q.codec,
        ext,
      }) || sanitizeFilenamePart(dh.media.title);
    relativeDest = `${stem}${ext}`;
  } else {
    const ep = dh.episode!;
    const epStem =
      renderEpisodeTemplate(settings.episodeTemplate, {
        show: dh.media.title,
        season: ep.season,
        episode: ep.episode,
        title: ep.title,
        resolution: q.resolution,
        source: q.source,
        ext,
      }) ||
      sanitizePathTemplateOutput(
        `${dh.media.title}/Season ${ep.season}/${dh.media.title} - S${String(ep.season).padStart(2, "0")}E${String(ep.episode).padStart(2, "0")}`,
      );
    relativeDest = `${epStem}${ext}`;
  }

  const destinationPath = join(root, relativeDest);

  // A previous run may have finished the copy/link before dying; skip
  // re-placing so attempts:2 is safe after SIGTERM mid-import.
  if (dh.postProcessDestinationPath) {
    try {
      await stat(dh.postProcessDestinationPath);
      await markItemDownloaded({ media: dh.media!, episode: dh.episode });
      return {
        success: true,
        destinationPath: dh.postProcessDestinationPath,
      };
    } catch {
      // dest gone — fall through and place again
    }
  }

  if (dh.isUpgrade)
    await detachSingleUpgradeTarget({
      mediaId: dh.media.id,
      episodeId: dh.episode?.id ?? null,
      destinationPath,
    });

  let placed: boolean;
  try {
    placed = await placeImportFile(srcVideo, destinationPath, op, dh.isUpgrade);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { success: false, reason: msg };
  }

  // Create (or refresh) a MediaFile record so the library listing reflects the processed file.
  try {
    const destFileName = basename(destinationPath);
    const fnData = parseFilenameMetadata(destFileName);
    const destMapped = remapPath(destinationPath);
    const destStat = await stat(destMapped, { bigint: true });
    const fp = fingerprintFromStats(destStat);
    const mi = await scanMediaInfo(destinationPath);

    const existingFile = await db
      .selectFrom("mediaFiles")
      .select("id")
      .where("filePath", "=", destinationPath)
      .limit(1)
      .executeTakeFirst();

    const rtParsed = parseReleaseTitle(dh.releaseTitle);
    const fileData = mi
      ? {
          mediaId: dh.media!.id,
          episodeId: dh.episode?.id ?? null,
          filePath: destinationPath,
          fileName: destFileName,
          ...fingerprintDbFields(fp),
          durationSecs: mi.durationSecs,
          releaseGroup:
            mi.releaseGroup ?? parseReleaseGroupFromTitle(dh.releaseTitle),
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
          audioFormat: rtParsed.audio,
          isProper: rtParsed.isProper,
          audioTracks: mi.audioTracks as object[],
          subtitleTracks: mi.subtitleTracks as object[],
          languageTags: classifyLanguageTags(
            mi.audioTracks as LibraryAudioTrack[],
            dh.releaseTitle,
          ),
          scannedAt: new Date(),
        }
      : {
          mediaId: dh.media!.id,
          episodeId: dh.episode?.id ?? null,
          filePath: destinationPath,
          fileName: destFileName,
          ...fingerprintDbFields(fp),
          releaseGroup: parseReleaseGroupFromTitle(dh.releaseTitle),
          resolution: fnData.resolution,
          source: fnData.source ?? q.source,
          hdrFormat: fnData.hdrFormat,
          audioFormat: rtParsed.audio,
          isProper: rtParsed.isProper,
          audioTracks: [] as object[],
          subtitleTracks: [] as object[],
          languageTags: [] as string[],
        };

    let newMediaFileId: number | null = null;
    if (existingFile) {
      await db
        .updateTable("mediaFiles")
        .set(mediaFileColumns(fileData))
        .where("id", "=", existingFile.id)
        .returning("id")
        .executeTakeFirstOrThrow();
      newMediaFileId = existingFile.id;
    } else {
      const created = await db
        .insertInto("mediaFiles")
        .values(mediaFileColumns(fileData))
        .returning("id")
        .executeTakeFirstOrThrow();
      newMediaFileId = created.id;
    }

    await syncAudioLanguageAlert({
      mediaId: dh.media!.id,
      episodeId: dh.episode?.id ?? null,
      tracks: mi ? (mi.audioTracks as LibraryAudioTrack[]) : null,
    }).catch((e) =>
      console.warn("[postProcess] audio language check failed:", e),
    );

    // Delete old files after a successful upgrade placement.
    if (dh.isUpgrade && newMediaFileId != null) {
      const newId = newMediaFileId;
      const upgradedEpisode = dh.episode;
      const upgradedMediaId = dh.media!.id;
      const oldFiles = await db
        .selectFrom("mediaFiles")
        .select(["id", "filePath"])
        .where((eb) =>
          upgradedEpisode != null
            ? eb.and([
                eb("episodeId", "=", upgradedEpisode.id),
                eb("id", "!=", newId),
              ])
            : eb.and([
                eb("mediaId", "=", upgradedMediaId),
                eb("episodeId", "is", null),
                eb("id", "!=", newId),
              ]),
        )
        .execute();

      const idsToDelete: number[] = [];
      await Promise.all(
        oldFiles.map(async (oldFile) => {
          // A duplicate row for the destination now points at the new file.
          if (oldFile.filePath === destinationPath) {
            idsToDelete.push(oldFile.id);
            return;
          }
          const oldDiskPath = resolve(oldFile.filePath);
          try {
            await unlink(oldFile.filePath);
            await detachSubtitleSidecars({
              videoPath: oldDiskPath,
              ignorePaths: [resolve(destinationPath)],
            });
            idsToDelete.push(oldFile.id);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "ENOENT") {
              await detachSubtitleSidecars({
                videoPath: oldDiskPath,
                ignorePaths: [resolve(destinationPath)],
              });
              idsToDelete.push(oldFile.id); // file already gone, clean up DB row
            } else {
              console.warn(
                `[postProcess/upgrade] Failed to delete old file ${oldFile.filePath}:`,
                e,
              );
            }
          }
        }),
      );
      if (idsToDelete.length > 0) {
        await db
          .deleteFrom("mediaFiles")
          .where("id", "in", idsToDelete)
          .execute();
      }

      if (oldFiles.length > 0) {
        console.log(
          `[postProcess/upgrade] Deleted ${oldFiles.length} old file(s) for media=${dh.media!.id}`,
        );
      }
    }
  } catch (e) {
    // Non-fatal: file is on disk, the record can be recovered via manual rescan.
    console.warn("[postProcess] MediaFile upsert failed:", e);
  }

  if (placed) {
    try {
      const allVideos = await listVideoFilesUnder(contentRoot).catch(() => [
        srcVideo,
      ]);
      await importSubtitleSidecars({
        sourceVideo: resolve(srcVideo),
        destinationVideo: resolve(destinationPath),
        operation: op,
        otherVideos: allVideos,
        searchRoot: contentRoot,
      });
    } catch (e) {
      console.warn("[postProcess] Subtitle handling failed:", e);
    }
  }

  // Mark the library item as downloaded now that the file is on disk.
  try {
    await markItemDownloaded({ media: dh.media!, episode: dh.episode });
  } catch (e) {
    console.warn("[postProcess] Status update to downloaded failed:", e);
  }

  await applyAfterImportAction(
    active.adapter,
    hash,
    afterImportAction({
      type: active.adapter.type,
      ratio: tor.ratio,
      seedingTimeSecs: tor.seedingTimeSecs,
      rules: await loadImportSeedRules({
        hash,
        indexer: dh.indexer,
        type: active.adapter.type,
        seedSweepEnabled: settings.seedSweepEnabled,
      }),
      seedSweepEnabled: settings.seedSweepEnabled,
      fullyImported: placed,
    }),
    "postProcess",
  );

  return { success: true, destinationPath };
}
