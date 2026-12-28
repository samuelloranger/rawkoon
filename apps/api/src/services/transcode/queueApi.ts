import { randomUUID } from "node:crypto";
import type {
  TranscodeExcludedFile,
  TranscodeJob,
  TranscodeJobSettings,
  TranscodeJobStatus,
  TranscodeQueueSettings,
  TranscodeSelection,
  TranscodeSummary,
} from "@rawkoon/shared/types";
import { db } from "@rawkoon/api/db/kysely";
import { jsonb } from "@rawkoon/api/db/rows";
import type { Json } from "@rawkoon/api/db/types";
import { touch } from "@rawkoon/api/db/touch";
import { roughEstimate } from "@rawkoon/api/services/transcode/estimate";
import { transcodeDispatcher } from "@rawkoon/api/services/transcode/index";
import {
  blockToTop,
  isInsideWindow,
  positionBetween,
} from "@rawkoon/api/services/transcode/queueMath";
import { loadQueueSettings } from "@rawkoon/api/services/transcode/repo";
import { resolveEligible } from "@rawkoon/api/services/transcode/estimateService";

/** A job with its poster, from the media item it belongs to. */
const jobsWithPoster = () =>
  db
    .selectFrom("transcode_jobs")
    .leftJoin("library_media as m", "m.id", "transcode_jobs.media_id")
    .select([
      "transcode_jobs.id",
      "transcode_jobs.media_file_id",
      "transcode_jobs.media_id",
      "transcode_jobs.batch_id",
      "transcode_jobs.title",
      "transcode_jobs.position",
      "transcode_jobs.status",
      "transcode_jobs.step",
      "transcode_jobs.source_bytes",
      "transcode_jobs.estimated_bytes",
      "transcode_jobs.output_bytes",
      "transcode_jobs.source_nlink",
      "transcode_jobs.progress",
      "transcode_jobs.ssim_avg",
      "transcode_jobs.ssim_min",
      "transcode_jobs.error",
      "transcode_jobs.created_at",
      "transcode_jobs.started_at",
      "transcode_jobs.finished_at",
      "m.poster_url",
    ])
    .select((eb) =>
      eb
        .ref("transcode_jobs.settings")
        .$castTo<TranscodeJobSettings>()
        .as("settings"),
    );

type Row = Awaited<
  ReturnType<ReturnType<typeof jobsWithPoster>["execute"]>
>[number];

function toJob(r: Row): TranscodeJob {
  return {
    id: r.id,
    media_file_id: r.media_file_id,
    media_id: r.media_id,
    batch_id: r.batch_id,
    title: r.title,
    position: r.position,
    status: r.status as TranscodeJobStatus,
    step: (r.step as TranscodeJob["step"]) ?? null,
    settings: r.settings,
    source_bytes: String(r.source_bytes),
    estimated_bytes:
      r.estimated_bytes != null ? String(r.estimated_bytes) : null,
    output_bytes: r.output_bytes != null ? String(r.output_bytes) : null,
    source_nlink: r.source_nlink,
    progress: r.progress,
    ssim_avg: r.ssim_avg,
    ssim_min: r.ssim_min,
    error: r.error,
    created_at: r.created_at.toISOString(),
    started_at: r.started_at?.toISOString() ?? null,
    finished_at: r.finished_at?.toISOString() ?? null,
    poster_url: r.poster_url ?? null,
    live: transcodeDispatcher.live(r.id),
  };
}

export async function enqueueSelection(
  sel: TranscodeSelection,
  settings: TranscodeJobSettings,
) {
  const { eligible, excluded } = await resolveEligible(sel, settings);
  const batchId = randomUUID();
  const tail = await db
    .selectFrom("transcode_jobs")
    .where("status", "=", "queued")
    .select((eb) => eb.fn.max("position").as("max"))
    .executeTakeFirstOrThrow();
  let pos = tail.max ?? 0;
  const created: number[] = [];
  const skipped: TranscodeExcludedFile[] = [...excluded];
  for (const { file, probe } of eligible) {
    pos += 1;
    try {
      const row = await db
        .insertInto("transcode_jobs")
        .values({
          media_file_id: file.id,
          media_id: file.mediaId,
          batch_id: batchId,
          title: file.title,
          position: pos,
          settings: jsonb(settings).$castTo<Json>(),
          source_bytes: file.sizeBytes,
          estimated_bytes: roughEstimate(probe, settings).totalBytes,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      created.push(row.id);
    } catch {
      // Partial unique index: another request queued this file first.
      skipped.push({
        file_id: file.id,
        title: file.title,
        reason: "Already queued",
      });
    }
  }
  return { batch_id: batchId, count: created.length, excluded: skipped };
}

export async function listJobs(
  statuses: TranscodeJobStatus[],
  since?: Date,
): Promise<TranscodeJob[]> {
  const filtered = jobsWithPoster()
    .where("transcode_jobs.status", "in", statuses)
    .$if(!!since, (q) =>
      q.where((eb) =>
        eb.or([
          eb("transcode_jobs.finished_at", "is", null),
          eb("transcode_jobs.finished_at", ">=", since!),
        ]),
      ),
    );
  const rows = await (statuses.every((s) => s === "queued" || s === "running")
    ? filtered.orderBy("transcode_jobs.position", "asc")
    : filtered.orderBy("transcode_jobs.finished_at", "desc")
  )
    .limit(1000)
    .execute();
  return rows.map(toJob);
}

export async function cancelOrRemove(
  id: number,
): Promise<"cancelled" | "removed" | "not_found" | "finished"> {
  const row = await db
    .selectFrom("transcode_jobs")
    .select("status")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row) return "not_found";
  if (row.status === "running")
    return transcodeDispatcher.cancel(id) ? "cancelled" : "not_found";
  if (row.status !== "queued") return "finished";
  // Conditional so a claim that lands between the read and this write is not overwritten.
  const r = await db
    .updateTable("transcode_jobs")
    .set({ status: "cancelled", finished_at: new Date() })
    .where("id", "=", id)
    .where("status", "=", "queued")
    .executeTakeFirstOrThrow();
  if (Number(r.numUpdatedRows) === 1) return "removed";
  return transcodeDispatcher.cancel(id) ? "cancelled" : "finished";
}

export async function removeBatch(batchId: string): Promise<number> {
  const r = await db
    .updateTable("transcode_jobs")
    .set({ status: "cancelled", finished_at: new Date() })
    .where("batch_id", "=", batchId)
    .where("status", "=", "queued")
    .executeTakeFirstOrThrow();
  return Number(r.numUpdatedRows);
}

export async function moveJob(
  id: number,
  body: { top?: true; before_id?: number; after_id?: number },
): Promise<boolean> {
  const row = await db
    .selectFrom("transcode_jobs")
    .select("status")
    .where("id", "=", id)
    .executeTakeFirst();
  if (row?.status !== "queued") return false;
  let pos: number;
  if (body.top) {
    const min = await db
      .selectFrom("transcode_jobs")
      .where("status", "=", "queued")
      .select((eb) => eb.fn.min("position").as("min"))
      .executeTakeFirstOrThrow();
    pos = positionBetween(null, min.min ?? 1);
  } else {
    const anchorId = (body.before_id ?? body.after_id)!;
    const anchor = await db
      .selectFrom("transcode_jobs")
      .select(["position", "status"])
      .where("id", "=", anchorId)
      .executeTakeFirst();
    if (anchor?.status !== "queued") return false;
    const neighbour = await db
      .selectFrom("transcode_jobs")
      .select("position")
      .where("status", "=", "queued")
      .where("id", "!=", id)
      .where("position", body.before_id ? "<" : ">", anchor.position)
      .orderBy("position", body.before_id ? "desc" : "asc")
      .limit(1)
      .executeTakeFirst();
    pos = body.before_id
      ? positionBetween(neighbour?.position ?? null, anchor.position)
      : positionBetween(anchor.position, neighbour?.position ?? null);
  }
  await db
    .updateTable("transcode_jobs")
    .set({ position: pos })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return true;
}

export async function moveBatchTop(batchId: string): Promise<number> {
  const rows = await db
    .selectFrom("transcode_jobs")
    .select("id")
    .where("batch_id", "=", batchId)
    .where("status", "=", "queued")
    .orderBy("position", "asc")
    .execute();
  const min = await db
    .selectFrom("transcode_jobs")
    .where("status", "=", "queued")
    .select((eb) => eb.fn.min("position").as("min"))
    .executeTakeFirstOrThrow();
  const positions = blockToTop(min.min ?? null, rows.length);
  await db.transaction().execute(async (trx) => {
    for (const [i, r] of rows.entries()) {
      await trx
        .updateTable("transcode_jobs")
        .set({ position: positions[i]! })
        .where("id", "=", r.id)
        .returning("id")
        .executeTakeFirstOrThrow();
    }
  });
  return rows.length;
}

export async function retryJob(id: number): Promise<boolean> {
  const row = await db
    .selectFrom("transcode_jobs")
    .select("status")
    .where("id", "=", id)
    .executeTakeFirst();
  if (row?.status !== "failed" && row?.status !== "cancelled") return false;
  const tail = await db
    .selectFrom("transcode_jobs")
    .where("status", "=", "queued")
    .select((eb) => eb.fn.max("position").as("max"))
    .executeTakeFirstOrThrow();
  try {
    await db
      .updateTable("transcode_jobs")
      .set({
        status: "queued",
        position: (tail.max ?? 0) + 1,
        error: null,
        step: null,
        progress: null,
        started_at: null,
        finished_at: null,
        output_bytes: null,
        ssim_avg: null,
        ssim_min: null,
      })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
    return true;
  } catch {
    return false;
  }
}

export async function clearHistory(): Promise<number> {
  const r = await db
    .deleteFrom("transcode_jobs")
    .where("status", "in", ["done", "failed", "cancelled"])
    .executeTakeFirstOrThrow();
  return Number(r.numDeletedRows);
}

export async function purgeOldHistory(): Promise<void> {
  const cutoff = new Date(Date.now() - 30 * 86_400_000);
  await db
    .deleteFrom("transcode_jobs")
    .where("status", "in", ["done", "failed", "cancelled"])
    .where("finished_at", "<", cutoff)
    .execute();
}

export async function updateQueueSettings(
  p: Partial<TranscodeQueueSettings>,
): Promise<TranscodeQueueSettings> {
  await loadQueueSettings();
  await touch(db, "transcode_settings")
    .set({
      paused: p.paused,
      window_enabled: p.window_enabled,
      window_start: p.window_start,
      window_end: p.window_end,
      ssim_threshold: p.ssim_threshold,
      ssim_clip_min: p.ssim_clip_min,
      cpu_threads: p.cpu_threads,
    })
    .where("id", "=", 1)
    .returning("id")
    .executeTakeFirstOrThrow();
  // Unpausing or lifting the run window should start work now, not on the next 10 s tick.
  if (p.paused === false || p.window_enabled === false) {
    void transcodeDispatcher.tick();
  }
  return loadQueueSettings();
}

export async function buildSummary(): Promise<TranscodeSummary> {
  await purgeOldHistory();
  const settings = await loadQueueSettings();
  const since30 = new Date(Date.now() - 30 * 86_400_000);
  const since24 = new Date(Date.now() - 86_400_000);
  const [active, done, failedCount, recent] = await Promise.all([
    jobsWithPoster()
      .where("transcode_jobs.status", "in", ["running", "queued"])
      .orderBy("transcode_jobs.position", "asc")
      .execute(),
    db
      .selectFrom("transcode_jobs")
      .select(["source_bytes", "output_bytes", "source_nlink"])
      .where("status", "=", "done")
      .where("finished_at", ">=", since30)
      .execute(),
    db
      .selectFrom("transcode_jobs")
      .select((eb) => eb.fn.countAll().as("count"))
      .where("status", "=", "failed")
      .where("finished_at", ">=", since30)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("transcode_jobs")
      .select((eb) => eb.fn.countAll().as("count"))
      .where("finished_at", ">=", since24)
      .executeTakeFirstOrThrow(),
  ]);
  const running = active.find((j) => j.status === "running") ?? null;
  const queued = active.filter((j) => j.status === "queued");
  let saved = 0n,
    pending = 0n;
  for (const d of done) {
    if (d.output_bytes == null) continue;
    const diff = d.source_bytes - d.output_bytes;
    if ((d.source_nlink ?? 1) > 1) pending += diff;
    else saved += diff;
  }
  const inWindow =
    !settings.window_enabled ||
    isInsideWindow(new Date(), settings.window_start, settings.window_end);
  const state = running
    ? "running"
    : settings.paused
      ? "paused"
      : queued.length && !inWindow
        ? "waiting_window"
        : queued.length
          ? "running"
          : "idle";
  const eta = queued.reduce(
    (t, j) => t + Math.round(Number(j.source_bytes) / 25_000_000),
    0,
  );
  return {
    show: active.length > 0 || Number(recent.count) > 0,
    state,
    window_start: settings.window_start,
    current: running ? toJob(running) : null,
    next: queued.slice(0, 2).map(toJob),
    queued_count: queued.length,
    queued_source_bytes: String(
      queued.reduce((t, j) => t + j.source_bytes, 0n),
    ),
    queued_eta_secs: eta,
    saved_bytes_30d: String(saved),
    done_count_30d: done.length,
    frees_after_seeding_bytes: String(pending),
    failed_count: Number(failedCount.count),
  };
}
