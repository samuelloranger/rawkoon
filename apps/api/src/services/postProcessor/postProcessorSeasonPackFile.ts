import { basename, resolve } from "node:path";
import { stat } from "node:fs/promises";

import { db } from "@rawkoon/api/db/kysely";
import { importSubtitleSidecars } from "@rawkoon/api/services/library/importSidecars";
import { mediaFileColumns } from "@rawkoon/api/services/postProcessor/postProcessorHelpers";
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
import { tracksCompatible } from "@rawkoon/api/utils/medias/mkvMerge";

/** Create or refresh the MediaFile row for one placed pack episode. */
export async function upsertPackMediaFile(opts: {
  mediaId: number;
  episodeId: number;
  destinationPath: string;
  fileName: string;
  releaseTitle: string;
  fallbackSource: string | null;
}): Promise<void> {
  const fnData = parseFilenameMetadata(opts.fileName);
  const destMapped = remapPath(opts.destinationPath);
  const destStat = await stat(destMapped, { bigint: true });
  const fp = fingerprintFromStats(destStat);
  const mi = await scanMediaInfo(opts.destinationPath);
  const existingFile = await db
    .selectFrom("mediaFiles")
    .select("id")
    .where("filePath", "=", opts.destinationPath)
    .limit(1)
    .executeTakeFirst();
  const rtParsedPack = parseReleaseTitle(opts.releaseTitle);
  const fileData = mi
    ? {
        mediaId: opts.mediaId,
        episodeId: opts.episodeId,
        filePath: opts.destinationPath,
        fileName: basename(opts.destinationPath),
        ...fingerprintDbFields(fp),
        durationSecs: mi.durationSecs,
        releaseGroup:
          mi.releaseGroup ?? parseReleaseGroupFromTitle(opts.releaseTitle),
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
        audioFormat: rtParsedPack.audio,
        isProper: rtParsedPack.isProper,
        audioTracks: mi.audioTracks as object[],
        subtitleTracks: mi.subtitleTracks as object[],
        languageTags: classifyLanguageTags(
          mi.audioTracks as LibraryAudioTrack[],
          opts.releaseTitle,
        ),
        scannedAt: new Date(),
      }
    : {
        mediaId: opts.mediaId,
        episodeId: opts.episodeId,
        filePath: opts.destinationPath,
        fileName: basename(opts.destinationPath),
        ...fingerprintDbFields(fp),
        releaseGroup: parseReleaseGroupFromTitle(opts.releaseTitle),
        resolution: fnData.resolution,
        source: fnData.source ?? opts.fallbackSource,
        hdrFormat: fnData.hdrFormat,
        audioFormat: rtParsedPack.audio,
        isProper: rtParsedPack.isProper,
        audioTracks: [] as object[],
        subtitleTracks: [] as object[],
        languageTags: [] as string[],
      };
  if (existingFile) {
    await db
      .updateTable("mediaFiles")
      .set(mediaFileColumns(fileData))
      .where("id", "=", existingFile.id)
      .returning("id")
      .executeTakeFirstOrThrow();
  } else {
    await db
      .insertInto("mediaFiles")
      .values(mediaFileColumns(fileData))
      .execute();
  }
}

/**
 * Why an episode can't be placed at its library path, or null. A template
 * without the episode number sends several episodes to one path, and a file
 * the library records for another episode is never replaced or adopted.
 */
export function packPathConflict(input: {
  sharedInPack: boolean;
  ownerEpisodeId: number | null;
  episodeId: number;
}): string | null {
  if (input.sharedInPack) {
    return "another episode in this pack renders to the same library path; check the episode naming template";
  }
  if (
    input.ownerEpisodeId != null &&
    input.ownerEpisodeId !== input.episodeId
  ) {
    return "its library path already holds another episode's file";
  }
  return null;
}

type MergePlacement = {
  kind: string;
  sources: { path: string; fileName: string }[];
};

/**
 * Checks every merge candidate before anything is placed, so an unmergeable
 * split episode fails the pack all-or-nothing. Returns the refusal reason.
 */
export async function preflightMerges(
  placements: MergePlacement[],
): Promise<string | null> {
  for (const placement of placements) {
    if (placement.kind !== "merge") continue;
    const [a, b] = placement.sources as [
      { path: string; fileName: string },
      { path: string; fileName: string },
    ];
    const [miA, miB] = await Promise.all([
      scanMediaInfo(a.path),
      scanMediaInfo(b.path),
    ]);
    if (!miA || !miB) {
      return `Season pack contains a split episode that MediaInfo cannot read — nothing imported. Could not scan "${miA ? b.fileName : a.fileName}".`;
    }
    if (!tracksCompatible(miA, miB)) {
      return `Season pack contains a split episode whose parts are not mergeable — nothing imported. "${a.fileName}" and "${b.fileName}" have different track layouts.`;
    }
  }
  return null;
}

/** Import the subtitles shipped with one episode's source file(s), never failing the episode. */
export async function importPackEpisodeSubtitles(opts: {
  sources: string[];
  destinationPath: string;
  operation: "hardlink" | "move";
  allVideos: string[];
  searchRoot: string;
}): Promise<void> {
  try {
    const sourceSet = new Set(opts.sources.map((path) => resolve(path)));
    for (const source of opts.sources) {
      await importSubtitleSidecars({
        sourceVideo: resolve(source),
        destinationVideo: resolve(opts.destinationPath),
        operation: opts.operation,
        otherVideos: opts.allVideos.filter(
          (path) =>
            !sourceSet.has(resolve(path)) || resolve(path) === resolve(source),
        ),
        searchRoot: opts.searchRoot,
      });
    }
  } catch (e) {
    console.warn("[postProcess/pack] Subtitle handling failed:", e);
  }
}
