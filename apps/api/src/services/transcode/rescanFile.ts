import { basename } from "node:path";
import { classifyLanguageTags, type LibraryAudioTrack } from "@rawkoon/shared";
import { db } from "@rawkoon/api/db/kysely";
import { jsonb } from "@rawkoon/api/db/rows";
import { emitLibraryUpdate } from "@rawkoon/api/services/libraryEvents";
import { triggerJellyfinLibraryScan } from "@rawkoon/api/services/jellyfin/jellyfinLibraryRefresh";
import {
  fingerprintDbFields,
  statFileFingerprint,
} from "@rawkoon/api/utils/medias/fileFingerprint";
import {
  remapPath,
  scanMediaInfo,
} from "@rawkoon/api/utils/medias/mediainfoScanner";

export async function rescanTranscodedFile(
  mediaFileId: number,
  finalDbPath: string,
): Promise<void> {
  const fp = await statFileFingerprint(remapPath(finalDbPath));
  if (!fp) throw new Error("Output file not found after replace");
  const mi = await scanMediaInfo(finalDbPath);
  if (!mi) throw new Error("mediainfo could not read the output");
  const row = await db
    .updateTable("mediaFiles")
    .set({
      filePath: finalDbPath,
      fileName: basename(finalDbPath),
      ...fingerprintDbFields(fp),
      durationSecs: mi.durationSecs,
      videoCodec: mi.videoCodec,
      videoProfile: mi.videoProfile,
      width: mi.width,
      height: mi.height,
      frameRate: mi.frameRate,
      bitDepth: mi.bitDepth,
      videoBitrate: mi.videoBitrate,
      hdrFormat: mi.hdrFormat,
      resolution: mi.resolution,
      audioTracks: jsonb(mi.audioTracks),
      subtitleTracks: jsonb(mi.subtitleTracks),
      languageTags: classifyLanguageTags(
        mi.audioTracks as LibraryAudioTrack[],
        null,
      ),
      scannedAt: new Date(),
    })
    .where("id", "=", mediaFileId)
    .returning((eb) => [
      "mediaId",
      eb
        .selectFrom("libraryEpisodes")
        .select("libraryEpisodes.mediaId")
        .whereRef("libraryEpisodes.id", "=", "mediaFiles.episodeId")
        .as("episodeMediaId"),
    ])
    .executeTakeFirstOrThrow();
  const mediaId = row.mediaId ?? row.episodeMediaId;
  if (mediaId) emitLibraryUpdate(mediaId);
  void triggerJellyfinLibraryScan().catch(() => {});
}
