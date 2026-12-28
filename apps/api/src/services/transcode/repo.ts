import { sql } from "kysely";
import type {
  TranscodeJobSettings,
  TranscodeQueueSettings,
  TranscodeStep,
} from "@rawkoon/shared/types";
import { db } from "@rawkoon/api/db/kysely";
import type {
  PipelineResult,
  PipelineSource,
} from "@rawkoon/api/services/transcode/pipeline";

export interface ClaimedJob {
  id: number;
  batchId: string;
  title: string;
  mediaId: number | null;
  mediaFileId: number | null;
  settings: TranscodeJobSettings;
  estimatedBytes: bigint | null;
  step: string | null;
  source: PipelineSource | null;
}

export interface TranscodeRepo {
  getSettings(): Promise<TranscodeQueueSettings>;
  claimNext(): Promise<ClaimedJob | null>;
  runningJobs(): Promise<ClaimedJob[]>;
  requeue(id: number): Promise<void>;
  markStep(id: number, step: TranscodeStep): Promise<void>;
  saveProgress(id: number, progress: number): Promise<void>;
  finish(id: number, r: PipelineResult): Promise<void>;
  batchRemaining(batchId: string): Promise<number>;
  batchSummary(batchId: string): Promise<{
    done: number;
    failed: number;
    savedBytes: bigint;
    pendingSeedBytes: bigint;
  }>;
}

export async function loadQueueSettings(): Promise<TranscodeQueueSettings> {
  const s = await db
    .insertInto("transcode_settings")
    .values({ id: 1, updated_at: new Date() })
    .onConflict((oc) =>
      oc
        .column("id")
        .doUpdateSet({
          id: 1,
          updated_at: (eb) => eb.ref("transcode_settings.updated_at"),
        }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return {
    paused: s.paused,
    window_enabled: s.window_enabled,
    window_start: s.window_start,
    window_end: s.window_end,
    ssim_threshold: s.ssim_threshold,
    ssim_clip_min: s.ssim_clip_min,
    cpu_threads: s.cpu_threads,
  };
}

/** A job with the file it encodes; the file fields are null when the file row is gone. */
const jobWithFile = () =>
  db
    .selectFrom("transcode_jobs")
    .leftJoin("media_files", "media_files.id", "transcode_jobs.media_file_id")
    .select([
      "transcode_jobs.id",
      "transcode_jobs.batch_id",
      "transcode_jobs.title",
      "transcode_jobs.media_id",
      "transcode_jobs.media_file_id",
      (eb) =>
        eb
          .ref("transcode_jobs.settings")
          .$castTo<TranscodeJobSettings>()
          .as("settings"),
      "transcode_jobs.estimated_bytes",
      "transcode_jobs.step",
      "media_files.file_path",
      "media_files.size_bytes",
      "media_files.file_mtime_ms",
      "media_files.file_dev",
      "media_files.file_ino",
    ]);

type JobRow = {
  id: number;
  batch_id: string;
  title: string;
  media_id: number | null;
  media_file_id: number | null;
  settings: TranscodeJobSettings;
  estimated_bytes: bigint | null;
  step: string | null;
  file_path: string | null;
  size_bytes: bigint | null;
  file_mtime_ms: bigint | null;
  file_dev: string | null;
  file_ino: string | null;
};

function toClaimed(row: JobRow): ClaimedJob {
  return {
    id: row.id,
    batchId: row.batch_id,
    title: row.title,
    mediaId: row.media_id,
    mediaFileId: row.media_file_id,
    settings: row.settings,
    estimatedBytes: row.estimated_bytes,
    step: row.step,
    source:
      row.file_path != null && row.size_bytes != null
        ? {
            dbPath: row.file_path,
            sizeBytes: row.size_bytes,
            fileMtimeMs: row.file_mtime_ms,
            fileDev: row.file_dev,
            fileIno: row.file_ino,
          }
        : null,
  };
}

function loadJob(id: number) {
  return jobWithFile().where("transcode_jobs.id", "=", id).executeTakeFirst();
}

export const prismaTranscodeRepo: TranscodeRepo = {
  getSettings: loadQueueSettings,

  async claimNext() {
    const { rows } = await sql<{ id: number }>`
      UPDATE transcode_jobs SET status = 'running', step = 'preflight', started_at = now(), progress = 0, error = NULL
      WHERE id = (
        SELECT id FROM transcode_jobs WHERE status = 'queued'
        ORDER BY position ASC LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      RETURNING id`.execute(db);
    if (!rows[0]) return null;
    const row = await loadJob(rows[0].id);
    return row ? toClaimed(row) : null;
  },

  async runningJobs() {
    const rows = await jobWithFile()
      .where("transcode_jobs.status", "=", "running")
      .execute();
    return rows.map(toClaimed);
  },

  async requeue(id) {
    await db
      .updateTable("transcode_jobs")
      .set({ status: "queued", step: null, progress: null, started_at: null })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  },

  async markStep(id, step) {
    await db
      .updateTable("transcode_jobs")
      .set({ step })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  },

  async saveProgress(id, progress) {
    await db
      .updateTable("transcode_jobs")
      .set({ progress })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  },

  async finish(id, r) {
    const base = {
      finished_at: new Date(),
      step: null,
      source_nlink: r.nlink ?? null,
      ssim_avg: r.ssimAvg ?? null,
      ssim_min: r.ssimMin ?? null,
    };
    if (r.ok) {
      await db
        .updateTable("transcode_jobs")
        .set({
          ...base,
          status: "done",
          progress: 1,
          output_bytes: r.outputBytes,
          error: null,
        })
        .where("id", "=", id)
        .returning("id")
        .executeTakeFirstOrThrow();
    } else {
      await db
        .updateTable("transcode_jobs")
        .set({
          ...base,
          status: r.cancelled ? "cancelled" : "failed",
          error: r.error,
        })
        .where("id", "=", id)
        .returning("id")
        .executeTakeFirstOrThrow();
    }
  },

  async batchRemaining(batchId) {
    const { count } = await db
      .selectFrom("transcode_jobs")
      .select((eb) => eb.fn.countAll().as("count"))
      .where("batch_id", "=", batchId)
      .where("status", "in", ["queued", "running"])
      .executeTakeFirstOrThrow();
    return Number(count);
  },

  async batchSummary(batchId) {
    const rows = await db
      .selectFrom("transcode_jobs")
      .select(["status", "source_bytes", "output_bytes", "source_nlink"])
      .where("batch_id", "=", batchId)
      .where("status", "in", ["done", "failed"])
      .execute();
    let savedBytes = 0n;
    let pendingSeedBytes = 0n;
    for (const r of rows) {
      if (r.status !== "done" || r.output_bytes == null) continue;
      const diff = r.source_bytes - r.output_bytes;
      if ((r.source_nlink ?? 1) > 1) pendingSeedBytes += diff;
      else savedBytes += diff;
    }
    return {
      done: rows.filter((r) => r.status === "done").length,
      failed: rows.filter((r) => r.status === "failed").length,
      savedBytes,
      pendingSeedBytes,
    };
  },
};
