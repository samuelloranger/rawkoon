import { basename } from "node:path";
import { classifyLanguageTags, type LibraryAudioTrack } from "@rawkoon/shared";
import { db } from "@rawkoon/api/db/kysely";
import { jsonb, toColumns } from "@rawkoon/api/db/rows";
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
    .updateTable("media_files")
    .set({
      file_path: finalDbPath,
      file_name: basename(finalDbPath),
      ...toColumns(fingerprintDbFields(fp)),
      duration_secs: mi.durationSecs,
      video_codec: mi.videoCodec,
      video_profile: mi.videoProfile,
      width: mi.width,
      height: mi.height,
      frame_rate: mi.frameRate,
      bit_depth: mi.bitDepth,
      video_bitrate: mi.videoBitrate,
      hdr_format: mi.hdrFormat,
      resolution: mi.resolution,
      audio_tracks: jsonb(mi.audioTracks),
      subtitle_tracks: jsonb(mi.subtitleTracks),
      language_tags: classifyLanguageTags(
        mi.audioTracks as LibraryAudioTrack[],
        null,
      ),
      scanned_at: new Date(),
    })
    .where("id", "=", mediaFileId)
    .returning((eb) => [
      "media_id",
      eb
        .selectFrom("library_episodes")
        .select("library_episodes.media_id")
        .whereRef("library_episodes.id", "=", "media_files.episode_id")
        .as("episode_media_id"),
    ])
    .executeTakeFirstOrThrow();
  const mediaId = row.media_id ?? row.episode_media_id;
  if (mediaId) emitLibraryUpdate(mediaId);
  void triggerJellyfinLibraryScan().catch(() => {});
}
