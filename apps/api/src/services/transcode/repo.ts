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
    .insertInto("transcodeSettings")
    .values({ id: 1, updatedAt: new Date() })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        id: 1,
        updatedAt: (eb) => eb.ref("transcodeSettings.updatedAt"),
      }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return {
    paused: s.paused,
    window_enabled: s.windowEnabled,
    window_start: s.windowStart,
    window_end: s.windowEnd,
    ssim_threshold: s.ssimThreshold,
    ssim_clip_min: s.ssimClipMin,
    cpu_threads: s.cpuThreads,
  };
}

/** A job with the file it encodes; the file fields are null when the file row is gone. */
const jobWithFile = () =>
  db
    .selectFrom("transcodeJobs")
    .leftJoin("mediaFiles", "mediaFiles.id", "transcodeJobs.mediaFileId")
    .select([
      "transcodeJobs.id",
      "transcodeJobs.batchId",
      "transcodeJobs.title",
      "transcodeJobs.mediaId",
      "transcodeJobs.mediaFileId",
      (eb) =>
        eb
          .ref("transcodeJobs.settings")
          .$castTo<TranscodeJobSettings>()
          .as("settings"),
      "transcodeJobs.estimatedBytes",
      "transcodeJobs.step",
      "mediaFiles.filePath",
      "mediaFiles.sizeBytes",
      "mediaFiles.fileMtimeMs",
      "mediaFiles.fileDev",
      "mediaFiles.fileIno",
    ]);

type JobRow = Awaited<
  ReturnType<ReturnType<typeof jobWithFile>["execute"]>
>[number];

function toClaimed(row: JobRow): ClaimedJob {
  return {
    id: row.id,
    batchId: row.batchId,
    title: row.title,
    mediaId: row.mediaId,
    mediaFileId: row.mediaFileId,
    settings: row.settings,
    estimatedBytes: row.estimatedBytes,
    step: row.step,
    source:
      row.filePath != null && row.sizeBytes != null
        ? {
            dbPath: row.filePath,
            sizeBytes: row.sizeBytes,
            fileMtimeMs: row.fileMtimeMs,
            fileDev: row.fileDev,
            fileIno: row.fileIno,
          }
        : null,
  };
}

function loadJob(id: number) {
  return jobWithFile().where("transcodeJobs.id", "=", id).executeTakeFirst();
}

export const transcodeRepo: TranscodeRepo = {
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
      .where("transcodeJobs.status", "=", "running")
      .execute();
    return rows.map(toClaimed);
  },

  async requeue(id) {
    await db
      .updateTable("transcodeJobs")
      .set({ status: "queued", step: null, progress: null, startedAt: null })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  },

  async markStep(id, step) {
    await db
      .updateTable("transcodeJobs")
      .set({ step })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  },

  async saveProgress(id, progress) {
    await db
      .updateTable("transcodeJobs")
      .set({ progress })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  },

  async finish(id, r) {
    const base = {
      finishedAt: new Date(),
      step: null,
      sourceNlink: r.nlink ?? null,
      ssimAvg: r.ssimAvg ?? null,
      ssimMin: r.ssimMin ?? null,
    };
    if (r.ok) {
      await db
        .updateTable("transcodeJobs")
        .set({
          ...base,
          status: "done",
          progress: 1,
          outputBytes: r.outputBytes,
          error: null,
        })
        .where("id", "=", id)
        .returning("id")
        .executeTakeFirstOrThrow();
    } else {
      await db
        .updateTable("transcodeJobs")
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
      .selectFrom("transcodeJobs")
      .select((eb) => eb.fn.countAll().as("count"))
      .where("batchId", "=", batchId)
      .where("status", "in", ["queued", "running"])
      .executeTakeFirstOrThrow();
    return Number(count);
  },

  async batchSummary(batchId) {
    const rows = await db
      .selectFrom("transcodeJobs")
      .select(["status", "sourceBytes", "outputBytes", "sourceNlink"])
      .where("batchId", "=", batchId)
      .where("status", "in", ["done", "failed"])
      .execute();
    let savedBytes = 0n;
    let pendingSeedBytes = 0n;
    for (const r of rows) {
      if (r.status !== "done" || r.outputBytes == null) continue;
      const diff = r.sourceBytes - r.outputBytes;
      if ((r.sourceNlink ?? 1) > 1) pendingSeedBytes += diff;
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
