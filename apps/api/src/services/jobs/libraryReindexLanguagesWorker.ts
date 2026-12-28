import type { Job } from "bullmq";
import { stat } from "node:fs/promises";
import { db } from "@rawkoon/api/db/kysely";
import { jsonb, toColumns } from "@rawkoon/api/db/rows";
import type { Json } from "@rawkoon/api/db/types";
import {
  fileUnchanged,
  fingerprintDbFields,
  fingerprintFromStats,
  mapPool,
} from "@rawkoon/api/utils/medias/fileFingerprint";
import {
  remapPath,
  scanMediaInfo,
} from "@rawkoon/api/utils/medias/mediainfoScanner";
import { classifyLanguageTags, type LibraryAudioTrack } from "@rawkoon/shared";
import {
  audioFormatFromTracks,
  missingAudioFields,
} from "@rawkoon/api/utils/medias/audioFields";

export type LibraryReindexLanguagesProgress = {
  current: number;
  total: number;
  current_file: string | null;
  updated: number;
  skipped: number;
  errors: number;
};

export type LibraryReindexLanguagesResult = {
  updated: number;
  skipped: number;
  errors: number;
};

const SCAN_CONCURRENCY = 4;
const DB_WRITE_CONCURRENCY = 8;
const PROGRESS_EVERY = 25;
/** Cursor page size for the full-table media_file sweep. */
const DB_PAGE_SIZE = 500;

/**
 * Re-runs mediainfo on every changed MediaFile and recomputes `languageTags`.
 * Unchanged files (same size+mtime) are not re-probed, but missing tags or
 * audio format are still derived from their stored tracks.
 */
export async function processLibraryReindexLanguagesJob(
  job: Job,
): Promise<LibraryReindexLanguagesResult> {
  const total = Number(
    (
      await db
        .selectFrom("media_files")
        .select((eb) => eb.fn.countAll().as("n"))
        .executeTakeFirstOrThrow()
    ).n,
  );

  const progress: LibraryReindexLanguagesProgress = {
    current: 0,
    total,
    current_file: null,
    updated: 0,
    skipped: 0,
    errors: 0,
  };
  await job.updateProgress(progress as unknown as object);

  type FileData = {
    sizeBytes?: bigint;
    fileMtimeMs?: bigint;
    fileDev?: string | null;
    fileIno?: string | null;
    audioTracks?: object[];
    subtitleTracks?: object[];
    languageTags?: string[];
    audioFormat?: string | null;
    scannedAt?: Date;
  };
  // An undefined field is left out of the write, as Prisma did.
  const columnsOf = ({ audioTracks, subtitleTracks, ...rest }: FileData) =>
    toColumns({
      ...rest,
      ...(audioTracks === undefined
        ? {}
        : { audioTracks: jsonb(audioTracks as Json) }),
      ...(subtitleTracks === undefined
        ? {}
        : { subtitleTracks: jsonb(subtitleTracks as Json) }),
    });
  type PendingWrite = {
    id: number;
    data: FileData;
  };
  const pendingWrites: PendingWrite[] = [];

  const flushWrites = async () => {
    if (pendingWrites.length === 0) return;
    const batch = pendingWrites.splice(0, pendingWrites.length);
    await mapPool(batch, DB_WRITE_CONCURRENCY, (w) =>
      db
        .updateTable("media_files")
        .set(columnsOf(w.data))
        .where("id", "=", w.id)
        .returning("id")
        .executeTakeFirstOrThrow(),
    );
  };

  let sinceProgress = 0;
  const bumpProgress = async (filePath: string | null) => {
    progress.current += 1;
    progress.current_file = filePath;
    sinceProgress += 1;
    if (sinceProgress >= PROGRESS_EVERY || progress.current >= progress.total) {
      sinceProgress = 0;
      await job.updateProgress(progress as unknown as object);
    }
  };

  const scanFile = async (file: {
    id: number;
    filePath: string;
    sizeBytes: bigint;
    fileMtimeMs: bigint | null;
    audioTracks: unknown;
    languageTags: string[];
    audioFormat: string | null;
  }) => {
    try {
      let st;
      try {
        st = await stat(remapPath(file.filePath), { bigint: true });
      } catch {
        progress.skipped += 1;
        await bumpProgress(file.filePath);
        return;
      }
      if (!st.isFile()) {
        progress.skipped += 1;
        await bumpProgress(file.filePath);
        return;
      }

      const fp = fingerprintFromStats(st);
      if (
        fileUnchanged(
          { sizeBytes: file.sizeBytes, fileMtimeMs: file.fileMtimeMs },
          fp,
        )
      ) {
        // Unchanged on disk, but an earlier scan may have stored tracks without
        // deriving tags/format; fill those from the stored tracks, no re-probe.
        const gaps = missingAudioFields(file);
        if (Object.keys(gaps).length > 0) {
          pendingWrites.push({ id: file.id, data: gaps });
          progress.updated += 1;
        } else {
          progress.skipped += 1;
        }
        await bumpProgress(file.filePath);
        return;
      }

      const mi = await scanMediaInfo(file.filePath);
      if (!mi) {
        progress.skipped += 1;
      } else {
        const tags = classifyLanguageTags(
          mi.audioTracks as LibraryAudioTrack[],
          null,
        );
        pendingWrites.push({
          id: file.id,
          data: {
            ...fingerprintDbFields(fp),
            audioTracks: mi.audioTracks as object[],
            subtitleTracks: mi.subtitleTracks as object[],
            languageTags: tags,
            ...(file.audioFormat == null
              ? { audioFormat: audioFormatFromTracks(mi.audioTracks) }
              : {}),
            scannedAt: new Date(),
          },
        });
        progress.updated += 1;
      }
    } catch (e) {
      console.warn(
        `[reindexLanguages] Failed to rescan "${file.filePath}":`,
        e,
      );
      progress.errors += 1;
    }
    await bumpProgress(file.filePath);
  };

  // Cursor batches instead of one findMany over every media_file: a large
  // library would otherwise buffer the whole table (and every pending write)
  // for the lifetime of the job.
  let cursor: { id: number } | undefined;
  for (;;) {
    let query = db
      .selectFrom("media_files")
      .select([
        "id",
        "file_path as filePath",
        "size_bytes as sizeBytes",
        "file_mtime_ms as fileMtimeMs",
        "audio_tracks as audioTracks",
        "language_tags as languageTags",
        "audio_format as audioFormat",
      ])
      .orderBy("id", "asc")
      .limit(DB_PAGE_SIZE);
    if (cursor) query = query.where("id", ">", cursor.id);
    const batch = await query.execute();
    if (batch.length === 0) break;

    await mapPool(batch, SCAN_CONCURRENCY, scanFile);
    await flushWrites();

    if (batch.length < DB_PAGE_SIZE) break;
    cursor = { id: batch[batch.length - 1]!.id };
  }

  progress.current_file = null;
  await job.updateProgress(progress as unknown as object);

  return {
    updated: progress.updated,
    skipped: progress.skipped,
    errors: progress.errors,
  };
}
