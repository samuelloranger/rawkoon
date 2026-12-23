import type {
  TranscodeJobSettings,
  TranscodeQueueSettings,
  TranscodeStep,
} from "@rawkoon/shared/types";
import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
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
  const s = await db.orm.public.TranscodeSettings.upsert({
    conflictOn: ["id"],
    create: { id: 1 },
    update: {},
  });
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

type JobRow = Awaited<ReturnType<typeof loadJob>>;

function loadJob(id: number) {
  return db.orm.public.TranscodeJob.whereUnique({ id })
    .include("mediaFile", (f) =>
      f.select("filePath", "sizeBytes", "fileMtimeMs", "fileDev", "fileIno"),
    )
    .first();
}

function toClaimed(row: NonNullable<JobRow>): ClaimedJob {
  const f = row.mediaFile;
  return {
    id: row.id,
    batchId: row.batchId,
    title: row.title,
    mediaId: row.mediaId,
    mediaFileId: row.mediaFileId,
    settings: row.settings as unknown as TranscodeJobSettings,
    estimatedBytes: row.estimatedBytes,
    step: row.step,
    source: f
      ? {
          dbPath: f.filePath,
          sizeBytes: f.sizeBytes,
          fileMtimeMs: f.fileMtimeMs,
          fileDev: f.fileDev,
          fileIno: f.fileIno,
        }
      : null,
  };
}

export const prismaTranscodeRepo: TranscodeRepo = {
  getSettings: loadQueueSettings,

  async claimNext() {
    const rows = await db.query(
      db.raw.sql`
      UPDATE transcode_jobs SET status = 'running', step = 'preflight', started_at = now(), progress = 0, error = NULL
      WHERE id = (
        SELECT id FROM transcode_jobs WHERE status = 'queued'
        ORDER BY position ASC LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      RETURNING id`
        .returnsRow({ id: db.sql.public.transcode_jobs.columns.id })
        .build(),
    );
    if (!rows[0]) return null;
    const row = await loadJob(rows[0].id);
    return row ? toClaimed(row) : null;
  },

  async runningJobs() {
    const rows = await db.orm.public.TranscodeJob.where({
      status: "running",
    })
      .include("mediaFile", (f) =>
        f.select("filePath", "sizeBytes", "fileMtimeMs", "fileDev", "fileIno"),
      )
      .all();
    return rows.map(toClaimed);
  },

  async requeue(id) {
    requireRow(
      await db.orm.public.TranscodeJob.whereUnique({ id }).updateFirst({
        status: "queued",
        step: null,
        progress: null,
        startedAt: null,
      }),
    );
  },

  async markStep(id, step) {
    requireRow(
      await db.orm.public.TranscodeJob.whereUnique({ id }).updateFirst({
        step,
      }),
    );
  },

  async saveProgress(id, progress) {
    requireRow(
      await db.orm.public.TranscodeJob.whereUnique({ id }).updateFirst({
        progress,
      }),
    );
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
      requireRow(
        await db.orm.public.TranscodeJob.whereUnique({ id }).updateFirst({
          ...base,
          status: "done",
          progress: 1,
          outputBytes: r.outputBytes,
          error: null,
        }),
      );
    } else {
      requireRow(
        await db.orm.public.TranscodeJob.whereUnique({ id }).updateFirst({
          ...base,
          status: r.cancelled ? "cancelled" : "failed",
          error: r.error,
        }),
      );
    }
  },

  async batchRemaining(batchId) {
    return (
      await db.orm.public.TranscodeJob.where({ batchId })
        .where((j) => j.status.in(["queued", "running"]))
        .aggregate((a) => ({ n: a.count() }))
    ).n;
  },

  async batchSummary(batchId) {
    const rows = await db.orm.public.TranscodeJob.where({ batchId })
      .where((j) => j.status.in(["done", "failed"]))
      .select("status", "sourceBytes", "outputBytes", "sourceNlink")
      .all();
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
