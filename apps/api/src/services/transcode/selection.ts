import { extname } from "node:path";
import type {
  TranscodeJobSettings,
  TranscodeSelection,
} from "@rawkoon/shared/types";
import { db } from "@rawkoon/api/db/kysely";
import type { Capabilities } from "@rawkoon/api/services/transcode/capabilities";
import { targetDims } from "@rawkoon/api/services/transcode/presets";
import type { SourceProbe } from "@rawkoon/api/services/transcode/probe";

export const VIDEO_EXTENSIONS = new Set([
  ".mkv",
  ".mp4",
  ".m4v",
  ".avi",
  ".mov",
  ".ts",
  ".m2ts",
  ".wmv",
  ".webm",
]);

export interface CandidateFile {
  id: number;
  title: string;
  dbPath: string;
  sizeBytes: bigint;
  mediaId: number | null;
  fileMtimeMs: bigint | null;
  fileDev: string | null;
  fileIno: string | null;
}

export function exclusionReason(o: {
  path: string;
  probe: SourceProbe | null;
  settings: TranscodeJobSettings;
  active: boolean;
  caps: Capabilities;
}): string | null {
  if (!VIDEO_EXTENSIONS.has(extname(o.path).toLowerCase()))
    return "Not a video file";
  if (o.active) return "Already queued";
  if (
    !o.caps.combos.some(
      (c) => c.codec === o.settings.codec && c.encoder === o.settings.encoder,
    )
  )
    return "Encoder not available";
  if (!o.probe?.video) return "Could not read the file";
  if (o.probe.dvProfile === 5)
    return "Dolby Vision profile 5 has no HDR10 fallback";
  if (
    o.settings.resolution !== "keep" &&
    targetDims(o.settings, o.probe) == null
  ) {
    return `Already ${o.settings.resolution}p or lower`;
  }
  return null;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export async function loadCandidates(
  sel: TranscodeSelection,
): Promise<CandidateFile[]> {
  // selectionSchema rejects this; without the guard an undefined media_id would match every file.
  if (!sel.file_ids?.length && sel.media_id === undefined) return [];
  let query = db
    .selectFrom("media_files")
    .leftJoin("library_media as m", "m.id", "media_files.media_id")
    .leftJoin("library_episodes as e", "e.id", "media_files.episode_id")
    .leftJoin("library_media as em", "em.id", "e.media_id")
    .select([
      "media_files.id",
      "media_files.file_path",
      "media_files.size_bytes",
      "media_files.media_id",
      "media_files.file_mtime_ms",
      "media_files.file_dev",
      "media_files.file_ino",
      "m.title as media_title",
      "e.season",
      "e.episode",
      "e.media_id as episode_media_id",
      "em.title as episode_media_title",
    ]);
  if (sel.file_ids?.length) {
    query = query.where("media_files.id", "in", sel.file_ids);
  } else if (sel.season != null) {
    query = query
      .where("e.media_id", "=", sel.media_id!)
      .where("e.season", "=", sel.season);
  } else {
    query = query.where((eb) =>
      eb.or([
        eb("media_files.media_id", "=", sel.media_id!),
        eb("e.media_id", "=", sel.media_id!),
      ]),
    );
  }
  const rows = await query
    .orderBy("e.season", "asc")
    .orderBy("e.episode", "asc")
    .orderBy("media_files.id", "asc")
    .execute();
  return rows.map((r) => ({
    id: r.id,
    title:
      r.season != null
        ? `${r.episode_media_title} — S${pad(r.season)}E${pad(r.episode!)}`
        : (r.media_title ?? `File ${r.id}`),
    dbPath: r.file_path,
    sizeBytes: r.size_bytes,
    mediaId: r.media_id ?? r.episode_media_id ?? null,
    fileMtimeMs: r.file_mtime_ms,
    fileDev: r.file_dev,
    fileIno: r.file_ino,
  }));
}
