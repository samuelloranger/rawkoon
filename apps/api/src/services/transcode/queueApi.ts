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
import { and, or } from "@prisma/orm-postgres/orm-client";
import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import type { Models, Scalars } from "@rawkoon/api/db/types";
import { roughEstimate } from "@rawkoon/api/services/transcode/estimate";
import { transcodeDispatcher } from "@rawkoon/api/services/transcode/index";
import {
  blockToTop,
  isInsideWindow,
  positionBetween,
} from "@rawkoon/api/services/transcode/queueMath";
import { loadQueueSettings } from "@rawkoon/api/services/transcode/repo";
import { resolveEligible } from "@rawkoon/api/services/transcode/estimateService";

type Row = Scalars<Models.public_TranscodeJob> & {
  media: { posterUrl: string | null } | null;
};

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
    settings: r.settings as unknown as TranscodeJobSettings,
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
    poster_url: r.media?.posterUrl ?? null,
    live: transcodeDispatcher.live(r.id),
  };
}

export async function enqueueSelection(
  sel: TranscodeSelection,
  settings: TranscodeJobSettings,
) {
  const { eligible, excluded } = await resolveEligible(sel, settings);
  const batchId = randomUUID();
  const tail = await db.orm.public.TranscodeJob.where({
    status: "queued",
  }).aggregate((a) => ({ position: a.max("position") }));
  let pos = tail.position ?? 0;
  const created: number[] = [];
  const skipped: TranscodeExcludedFile[] = [...excluded];
  for (const { file, probe } of eligible) {
    pos += 1;
    try {
      const row = await db.orm.public.TranscodeJob.create({
        mediaFileId: file.id,
        mediaId: file.mediaId,
        batchId,
        title: file.title,
        position: pos,
        settings: { ...settings },
        sourceBytes: file.sizeBytes,
        estimatedBytes: roughEstimate(probe, settings).totalBytes,
      });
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
  const rows = await db.orm.public.TranscodeJob.where((j) =>
    j.status.in(statuses),
  )
    .with(
      (q) =>
        since &&
        q.where((j) => or(j.finishedAt.isNull(), j.finishedAt.gte(since))),
    )
    .include("media", (m) => m.select("posterUrl"))
    .orderBy((j) =>
      statuses.every((s) => s === "queued" || s === "running")
        ? j.position.asc()
        : j.finishedAt.desc(),
    )
    .limit(1000)
    .all();
  return rows.map(toJob);
}

export async function cancelOrRemove(
  id: number,
): Promise<"cancelled" | "removed" | "not_found" | "finished"> {
  const row = await db.orm.public.TranscodeJob.whereUnique({ id })
    .select("status")
    .first();
  if (!row) return "not_found";
  if (row.status === "running")
    return transcodeDispatcher.cancel(id) ? "cancelled" : "not_found";
  if (row.status !== "queued") return "finished";
  // Conditional so a claim that lands between the read and this write is not overwritten.
  const r = await db.orm.public.TranscodeJob.where({
    id,
    status: "queued",
  }).updateAndCount({ status: "cancelled", finishedAt: new Date() });
  if (r === 1) return "removed";
  return transcodeDispatcher.cancel(id) ? "cancelled" : "finished";
}

export async function removeBatch(batchId: string): Promise<number> {
  return db.orm.public.TranscodeJob.where({
    batchId,
    status: "queued",
  }).updateAndCount({ status: "cancelled", finishedAt: new Date() });
}

export async function moveJob(
  id: number,
  body: { top?: true; before_id?: number; after_id?: number },
): Promise<boolean> {
  const row = await db.orm.public.TranscodeJob.whereUnique({ id })
    .select("status")
    .first();
  if (row?.status !== "queued") return false;
  let pos: number;
  if (body.top) {
    const min = await db.orm.public.TranscodeJob.where({
      status: "queued",
    }).aggregate((a) => ({ position: a.min("position") }));
    pos = positionBetween(null, min.position ?? 1);
  } else {
    const anchorId = (body.before_id ?? body.after_id)!;
    const anchor = await db.orm.public.TranscodeJob.whereUnique({
      id: anchorId,
    })
      .select("position", "status")
      .first();
    if (anchor?.status !== "queued") return false;
    const neighbour = await db.orm.public.TranscodeJob.where((j) =>
      and(
        j.status.eq("queued"),
        j.id.neq(id),
        body.before_id
          ? j.position.lt(anchor.position)
          : j.position.gt(anchor.position),
      ),
    )
      .orderBy((j) => (body.before_id ? j.position.desc() : j.position.asc()))
      .select("position")
      .first();
    pos = body.before_id
      ? positionBetween(neighbour?.position ?? null, anchor.position)
      : positionBetween(anchor.position, neighbour?.position ?? null);
  }
  requireRow(
    await db.orm.public.TranscodeJob.whereUnique({ id }).updateFirst({
      position: pos,
    }),
  );
  return true;
}

export async function moveBatchTop(batchId: string): Promise<number> {
  const rows = await db.orm.public.TranscodeJob.where({
    batchId,
    status: "queued",
  })
    .orderBy((j) => j.position.asc())
    .select("id")
    .all();
  const min = await db.orm.public.TranscodeJob.where({
    status: "queued",
  }).aggregate((a) => ({ position: a.min("position") }));
  const positions = blockToTop(min.position ?? null, rows.length);
  await db.transaction(async (tx) => {
    for (const [i, r] of rows.entries()) {
      requireRow(
        await tx.orm.public.TranscodeJob.whereUnique({ id: r.id }).updateFirst({
          position: positions[i],
        }),
      );
    }
  });
  return rows.length;
}

export async function retryJob(id: number): Promise<boolean> {
  const row = await db.orm.public.TranscodeJob.whereUnique({ id })
    .select("status")
    .first();
  if (row?.status !== "failed" && row?.status !== "cancelled") return false;
  const tail = await db.orm.public.TranscodeJob.where({
    status: "queued",
  }).aggregate((a) => ({ position: a.max("position") }));
  try {
    requireRow(
      await db.orm.public.TranscodeJob.whereUnique({ id }).updateFirst({
        status: "queued",
        position: (tail.position ?? 0) + 1,
        error: null,
        step: null,
        progress: null,
        startedAt: null,
        finishedAt: null,
        outputBytes: null,
        ssimAvg: null,
        ssimMin: null,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export async function clearHistory(): Promise<number> {
  return db.orm.public.TranscodeJob.where((j) =>
    j.status.in(["done", "failed", "cancelled"]),
  ).deleteAndCount();
}

export async function purgeOldHistory(): Promise<void> {
  const cutoff = new Date(Date.now() - 30 * 86_400_000);
  await db.orm.public.TranscodeJob.where((j) =>
    and(j.status.in(["done", "failed", "cancelled"]), j.finishedAt.lt(cutoff)),
  ).deleteAndCount();
}

export async function updateQueueSettings(
  p: Partial<TranscodeQueueSettings>,
): Promise<TranscodeQueueSettings> {
  await loadQueueSettings();
  requireRow(
    await db.orm.public.TranscodeSettings.whereUnique({ id: 1 }).updateFirst({
      paused: p.paused,
      windowEnabled: p.window_enabled,
      windowStart: p.window_start,
      windowEnd: p.window_end,
      ssimThreshold: p.ssim_threshold,
      ssimClipMin: p.ssim_clip_min,
      cpuThreads: p.cpu_threads,
    }),
  );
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
    db.orm.public.TranscodeJob.where((j) => j.status.in(["running", "queued"]))
      .include("media", (m) => m.select("posterUrl"))
      .orderBy((j) => j.position.asc())
      .all(),
    db.orm.public.TranscodeJob.where((j) =>
      and(j.status.eq("done"), j.finishedAt.gte(since30)),
    )
      .select("sourceBytes", "outputBytes", "sourceNlink")
      .all(),
    db.orm.public.TranscodeJob.where((j) =>
      and(j.status.eq("failed"), j.finishedAt.gte(since30)),
    )
      .aggregate((a) => ({ n: a.count() }))
      .then((c) => c.n),
    db.orm.public.TranscodeJob.where((j) => j.finishedAt.gte(since24))
      .aggregate((a) => ({ n: a.count() }))
      .then((c) => c.n),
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
    show: active.length > 0 || recent > 0,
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
    failed_count: failedCount,
  };
}
