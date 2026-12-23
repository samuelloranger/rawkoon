import { basename } from "node:path";
import { classifyLanguageTags, type LibraryAudioTrack } from "@rawkoon/shared";
import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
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
  const row = requireRow(
    await db.orm.public.MediaFile.whereUnique({ id: mediaFileId })
      .select("mediaId")
      .include("episode", (e) => e.select("mediaId"))
      .updateFirst({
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
        audioTracks: mi.audioTracks,
        subtitleTracks: mi.subtitleTracks,
        languageTags: classifyLanguageTags(
          mi.audioTracks as LibraryAudioTrack[],
          null,
        ),
        scannedAt: new Date(),
      }),
  );
  const mediaId = row.mediaId ?? row.episode?.mediaId;
  if (mediaId) emitLibraryUpdate(mediaId);
  void triggerJellyfinLibraryScan().catch(() => {});
}
