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
    .selectFrom("transcodeJobs")
    .leftJoin("libraryMedia as m", "m.id", "transcodeJobs.mediaId")
    .select([
      "transcodeJobs.id",
      "transcodeJobs.mediaFileId",
      "transcodeJobs.mediaId",
      "transcodeJobs.batchId",
      "transcodeJobs.title",
      "transcodeJobs.position",
      "transcodeJobs.status",
      "transcodeJobs.step",
      "transcodeJobs.sourceBytes",
      "transcodeJobs.estimatedBytes",
      "transcodeJobs.outputBytes",
      "transcodeJobs.sourceNlink",
      "transcodeJobs.progress",
      "transcodeJobs.ssimAvg",
      "transcodeJobs.ssimMin",
      "transcodeJobs.error",
      "transcodeJobs.createdAt",
      "transcodeJobs.startedAt",
      "transcodeJobs.finishedAt",
      "m.posterUrl",
    ])
    .select((eb) =>
      eb
        .ref("transcodeJobs.settings")
        .$castTo<TranscodeJobSettings>()
        .as("settings"),
    );

type Row = Awaited<
  ReturnType<ReturnType<typeof jobsWithPoster>["execute"]>
>[number];

function toJob(r: Row): TranscodeJob {
  return {
    id: r.id,
    media_file_id: r.mediaFileId,
    media_id: r.mediaId,
    batch_id: r.batchId,
    title: r.title,
    position: r.position,
    status: r.status as TranscodeJobStatus,
    step: (r.step as TranscodeJob["step"]) ?? null,
    settings: r.settings,
    source_bytes: String(r.sourceBytes),
    estimated_bytes: r.estimatedBytes != null ? String(r.estimatedBytes) : null,
    output_bytes: r.outputBytes != null ? String(r.outputBytes) : null,
    source_nlink: r.sourceNlink,
    progress: r.progress,
    ssim_avg: r.ssimAvg,
    ssim_min: r.ssimMin,
    error: r.error,
    created_at: r.createdAt.toISOString(),
    started_at: r.startedAt?.toISOString() ?? null,
    finished_at: r.finishedAt?.toISOString() ?? null,
    poster_url: r.posterUrl ?? null,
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
    .selectFrom("transcodeJobs")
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
        .insertInto("transcodeJobs")
        .values({
          mediaFileId: file.id,
          mediaId: file.mediaId,
          batchId,
          title: file.title,
          position: pos,
          settings: jsonb(settings).$castTo<Json>(),
          sourceBytes: file.sizeBytes,
          estimatedBytes: roughEstimate(probe, settings).totalBytes,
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
    .where("transcodeJobs.status", "in", statuses)
    .$if(!!since, (q) =>
      q.where((eb) =>
        eb.or([
          eb("transcodeJobs.finishedAt", "is", null),
          eb("transcodeJobs.finishedAt", ">=", since!),
        ]),
      ),
    );
  const rows = await (statuses.every((s) => s === "queued" || s === "running")
    ? filtered.orderBy("transcodeJobs.position", "asc")
    : filtered.orderBy("transcodeJobs.finishedAt", "desc")
  )
    .limit(1000)
    .execute();
  return rows.map(toJob);
}

export async function cancelOrRemove(
  id: number,
): Promise<"cancelled" | "removed" | "not_found" | "finished"> {
  const row = await db
    .selectFrom("transcodeJobs")
    .select("status")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row) return "not_found";
  if (row.status === "running")
    return transcodeDispatcher.cancel(id) ? "cancelled" : "not_found";
  if (row.status !== "queued") return "finished";
  // Conditional so a claim that lands between the read and this write is not overwritten.
  const r = await db
    .updateTable("transcodeJobs")
    .set({ status: "cancelled", finishedAt: new Date() })
    .where("id", "=", id)
    .where("status", "=", "queued")
    .executeTakeFirstOrThrow();
  if (Number(r.numUpdatedRows) === 1) return "removed";
  return transcodeDispatcher.cancel(id) ? "cancelled" : "finished";
}

export async function removeBatch(batchId: string): Promise<number> {
  const r = await db
    .updateTable("transcodeJobs")
    .set({ status: "cancelled", finishedAt: new Date() })
    .where("batchId", "=", batchId)
    .where("status", "=", "queued")
    .executeTakeFirstOrThrow();
  return Number(r.numUpdatedRows);
}

export async function moveJob(
  id: number,
  body: { top?: true; before_id?: number; after_id?: number },
): Promise<boolean> {
  const row = await db
    .selectFrom("transcodeJobs")
    .select("status")
    .where("id", "=", id)
    .executeTakeFirst();
  if (row?.status !== "queued") return false;
  let pos: number;
  if (body.top) {
    const min = await db
      .selectFrom("transcodeJobs")
      .where("status", "=", "queued")
      .select((eb) => eb.fn.min("position").as("min"))
      .executeTakeFirstOrThrow();
    pos = positionBetween(null, min.min ?? 1);
  } else {
    const anchorId = (body.before_id ?? body.after_id)!;
    const anchor = await db
      .selectFrom("transcodeJobs")
      .select(["position", "status"])
      .where("id", "=", anchorId)
      .executeTakeFirst();
    if (anchor?.status !== "queued") return false;
    const neighbour = await db
      .selectFrom("transcodeJobs")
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
    .updateTable("transcodeJobs")
    .set({ position: pos })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return true;
}

export async function moveBatchTop(batchId: string): Promise<number> {
  const rows = await db
    .selectFrom("transcodeJobs")
    .select("id")
    .where("batchId", "=", batchId)
    .where("status", "=", "queued")
    .orderBy("position", "asc")
    .execute();
  const min = await db
    .selectFrom("transcodeJobs")
    .where("status", "=", "queued")
    .select((eb) => eb.fn.min("position").as("min"))
    .executeTakeFirstOrThrow();
  const positions = blockToTop(min.min ?? null, rows.length);
  await db.transaction().execute(async (trx) => {
    for (const [i, r] of rows.entries()) {
      await trx
        .updateTable("transcodeJobs")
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
    .selectFrom("transcodeJobs")
    .select("status")
    .where("id", "=", id)
    .executeTakeFirst();
  if (row?.status !== "failed" && row?.status !== "cancelled") return false;
  const tail = await db
    .selectFrom("transcodeJobs")
    .where("status", "=", "queued")
    .select((eb) => eb.fn.max("position").as("max"))
    .executeTakeFirstOrThrow();
  try {
    await db
      .updateTable("transcodeJobs")
      .set({
        status: "queued",
        position: (tail.max ?? 0) + 1,
        error: null,
        step: null,
        progress: null,
        startedAt: null,
        finishedAt: null,
        outputBytes: null,
        ssimAvg: null,
        ssimMin: null,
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
    .deleteFrom("transcodeJobs")
    .where("status", "in", ["done", "failed", "cancelled"])
    .executeTakeFirstOrThrow();
  return Number(r.numDeletedRows);
}

export async function purgeOldHistory(): Promise<void> {
  const cutoff = new Date(Date.now() - 30 * 86_400_000);
  await db
    .deleteFrom("transcodeJobs")
    .where("status", "in", ["done", "failed", "cancelled"])
    .where("finishedAt", "<", cutoff)
    .execute();
}

export async function updateQueueSettings(
  p: Partial<TranscodeQueueSettings>,
): Promise<TranscodeQueueSettings> {
  await loadQueueSettings();
  await touch(db, "transcodeSettings")
    .set({
      paused: p.paused,
      windowEnabled: p.window_enabled,
      windowStart: p.window_start,
      windowEnd: p.window_end,
      ssimThreshold: p.ssim_threshold,
      ssimClipMin: p.ssim_clip_min,
      cpuThreads: p.cpu_threads,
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
      .where("transcodeJobs.status", "in", ["running", "queued"])
      .orderBy("transcodeJobs.position", "asc")
      .execute(),
    db
      .selectFrom("transcodeJobs")
      .select(["sourceBytes", "outputBytes", "sourceNlink"])
      .where("status", "=", "done")
      .where("finishedAt", ">=", since30)
      .execute(),
    db
      .selectFrom("transcodeJobs")
      .select((eb) => eb.fn.countAll().as("count"))
      .where("status", "=", "failed")
      .where("finishedAt", ">=", since30)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("transcodeJobs")
      .select((eb) => eb.fn.countAll().as("count"))
      .where("finishedAt", ">=", since24)
      .executeTakeFirstOrThrow(),
  ]);
  const running = active.find((j) => j.status === "running") ?? null;
  const queued = active.filter((j) => j.status === "queued");
  let saved = 0n,
    pending = 0n;
  for (const d of done) {
    if (d.outputBytes == null) continue;
    const diff = d.sourceBytes - d.outputBytes;
    if ((d.sourceNlink ?? 1) > 1) pending += diff;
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
    (t, j) => t + Math.round(Number(j.sourceBytes) / 25_000_000),
    0,
  );
  return {
    show: active.length > 0 || Number(recent.count) > 0,
    state,
    window_start: settings.window_start,
    current: running ? toJob(running) : null,
    next: queued.slice(0, 2).map(toJob),
    queued_count: queued.length,
    queued_source_bytes: String(queued.reduce((t, j) => t + j.sourceBytes, 0n)),
    queued_eta_secs: eta,
    saved_bytes_30d: String(saved),
    done_count_30d: done.length,
    frees_after_seeding_bytes: String(pending),
    failed_count: Number(failedCount.count),
  };
}
