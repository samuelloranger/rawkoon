import { stat } from "node:fs/promises";
import { basename } from "node:path";

import { db } from "@rawkoon/api/db/kysely";
import {
  markEpisodeDownloaded,
  markMediaDownloaded,
} from "@rawkoon/api/services/library/libraryStatus";
import { mediaFileColumns } from "@rawkoon/api/services/postProcessor/postProcessorHelpers";
import { classifyLanguageTags, type LibraryAudioTrack } from "@rawkoon/shared";
import { parseFilenameMetadata } from "@rawkoon/api/utils/medias/filenameParser";
import {
  fingerprintDbFields,
  fingerprintFromStats,
} from "@rawkoon/api/utils/medias/fileFingerprint";
import {
  remapPath,
  scanMediaInfo,
} from "@rawkoon/api/utils/medias/mediainfoScanner";

export async function persistMediaAndStatuses(opts: {
  destinationPathHost: string;
  mediaId: number;
  episodeId: number | null;
  releaseStemForLanguages: string;
  libraryRow: {
    id: number;
    type: string;
    tmdbStatus: string | null;
  };
}) {
  const destMapped = remapPath(opts.destinationPathHost);
  const destBase = basename(opts.destinationPathHost);
  const fnData = parseFilenameMetadata(destBase);
  const destStat = await stat(destMapped, { bigint: true });
  const fp = fingerprintFromStats(destStat);
  const mi = await scanMediaInfo(destMapped).catch(() => null);

  const fileDataMi = mi
    ? {
        mediaId: opts.mediaId,
        episodeId: opts.episodeId,
        filePath: opts.destinationPathHost,
        fileName: destBase,
        ...fingerprintDbFields(fp),
        durationSecs: mi.durationSecs,
        releaseGroup: mi.releaseGroup,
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
        audioTracks: mi.audioTracks as object[],
        subtitleTracks: mi.subtitleTracks as object[],
        languageTags: classifyLanguageTags(
          mi.audioTracks as LibraryAudioTrack[],
          opts.releaseStemForLanguages,
        ),
        scannedAt: new Date(),
      }
    : {
        mediaId: opts.mediaId,
        episodeId: opts.episodeId,
        filePath: opts.destinationPathHost,
        fileName: destBase,
        ...fingerprintDbFields(fp),
        durationSecs: null as number | null,
        releaseGroup: null as string | null,
        resolution: fnData.resolution,
        source: fnData.source ?? null,
        hdrFormat: fnData.hdrFormat,
        audioTracks: [] as object[],
        subtitleTracks: [] as object[],
        languageTags: [] as string[],
        videoCodec: null as string | null,
        videoProfile: null as string | null,
        width: null as number | null,
        height: null as number | null,
        frameRate: null as number | null,
        bitDepth: null as number | null,
        videoBitrate: null as number | null,
      };

  const existing = await db
    .selectFrom("mediaFiles")
    .select("id")
    .where("filePath", "=", opts.destinationPathHost)
    .limit(1)
    .executeTakeFirst();

  let mfRow: { id: number };
  if (existing) {
    mfRow = await db
      .updateTable("mediaFiles")
      .set(mediaFileColumns(fileDataMi))
      .where("id", "=", existing.id)
      .returning("id")
      .executeTakeFirstOrThrow();
  } else {
    mfRow = await db
      .insertInto("mediaFiles")
      .values(mediaFileColumns(fileDataMi))
      .returning("id")
      .executeTakeFirstOrThrow();
  }

  if (opts.episodeId != null) {
    const updated = await markEpisodeDownloaded({
      mediaId: opts.mediaId,
      episodeId: opts.episodeId,
      downloadedAt: new Date(),
    });
    if (!updated) {
      throw new Error(`library_episodes ${opts.episodeId} is missing`);
    }
  }

  if (opts.mediaId != null) {
    const updated = await markMediaDownloaded({ mediaId: opts.mediaId });
    if (!updated) {
      throw new Error(`library_media ${opts.mediaId} is missing`);
    }
  }

  return mfRow;
}
