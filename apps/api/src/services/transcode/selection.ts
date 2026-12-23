import { extname } from "node:path";
import type {
  TranscodeJobSettings,
  TranscodeSelection,
} from "@rawkoon/shared/types";
import { or } from "@prisma/orm-postgres/orm-client";
import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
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
  const rows = await db.orm.public.MediaFile.where((r) => {
    if (sel.file_ids?.length) return r.id.in(sel.file_ids);
    const mediaId = sel.media_id;
    // shortcut: selectionSchema requires file_ids or media_id, so this never fires; without it an undefined mediaId would match every file.
    if (mediaId === undefined) throw new Error("Select files or a media item");
    if (sel.season != null)
      return r.episode.some({ mediaId, season: sel.season });
    return or(r.mediaId.eq(mediaId), r.episode.some({ mediaId }));
  })
    .select(
      "id",
      "filePath",
      "sizeBytes",
      "mediaId",
      "fileMtimeMs",
      "fileDev",
      "fileIno",
    )
    .include("media", (m) => m.select("title"))
    .include("episode", (e) =>
      e
        .select("season", "episode", "mediaId")
        .include("media", (m) => m.select("title")),
    )
    .orderBy([
      (r) => r.episode.season.asc(),
      (r) => r.episode.episode.asc(),
      (r) => r.id.asc(),
    ])
    .all();
  return rows.map((r) => ({
    id: r.id,
    title: r.episode
      ? `${requireRow(r.episode.media).title} — S${pad(r.episode.season)}E${pad(r.episode.episode)}`
      : (r.media?.title ?? `File ${r.id}`),
    dbPath: r.filePath,
    sizeBytes: r.sizeBytes,
    mediaId: r.mediaId ?? r.episode?.mediaId ?? null,
    fileMtimeMs: r.fileMtimeMs,
    fileDev: r.fileDev,
    fileIno: r.fileIno,
  }));
}
