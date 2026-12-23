import type {
  ClipFailedItem,
  ClipKind,
  ClipProgress,
  ClipSettings,
  ClipSummary,
} from "@rawkoon/shared/types";
import { all, and } from "@prisma/orm-postgres/orm-client";
import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import { assertClipsRootSafe } from "@rawkoon/api/services/clips/clipGuard";
import {
  clampStart,
  sourceKeyFor,
} from "@rawkoon/api/services/clips/clipPipeline";
import {
  deleteAllClipFiles,
  ClipStoreError,
  deleteClip,
  sweepOrphans,
  sweepStaleTemps,
} from "@rawkoon/api/services/clips/clipStore";

// Lazy: queueService opens Valkey connections, and importing it at load would drag them into every route test.
const queue = async () =>
  (await import("@rawkoon/api/services/queueService")).clipsQueue;

const STALE_RUNNING_MS = 30 * 60_000;
const STALE_TEMP_MS = 60 * 60_000;

export async function loadClipSettings(): Promise<ClipSettings> {
  const s = await db.orm.public.ClipSettings.upsert({
    conflictOn: ["id"],
    create: { id: 1 },
    update: {},
  });
  return { enabled: s.enabled, paused: s.paused };
}

/** Pausing the queue stops dequeuing; a running encode finishes. */
export async function syncQueuePause(): Promise<void> {
  const { paused } = await loadClipSettings();
  const q = await queue();
  if (paused) await q.pause();
  else await q.resume();
}

/**
 * The worker lives in this process, so a row marked running before the process started was cut short
 * by a restart: it goes back in line now instead of after the stale timeout. A row this process has
 * already started (the worker polls before this runs) is left alone.
 */
export async function requeueInterruptedClips(
  processStart = new Date(Date.now() - process.uptime() * 1000),
): Promise<number> {
  const count = await db.orm.public.PreviewClip.where((c) =>
    and(c.status.eq("running"), c.updatedAt.lt(processStart)),
  ).updateAndCount({ status: "queued" });
  if (count > 0 && (await loadClipSettings()).enabled) await enqueueQueued();
  return count;
}

/** Throws ClipSafetyError (nothing is changed) when enabling with an unsafe clips folder. */
export async function updateClipSettings(patch: {
  enabled?: boolean;
  paused?: boolean;
}): Promise<ClipSettings> {
  const before = await loadClipSettings();
  if (patch.enabled && !before.enabled) await assertClipsRootSafe();
  const s = requireRow(
    await db.orm.public.ClipSettings.whereUnique({ id: 1 }).updateFirst(patch),
  );
  await syncQueuePause();
  if (s.enabled && !before.enabled) await reconcileClips();
  return { enabled: s.enabled, paused: s.paused };
}

export async function enqueueClip(clipId: number): Promise<void> {
  await (await queue()).add("cut", { clipId }, { jobId: `clip-${clipId}` });
}

async function enqueueQueued(): Promise<void> {
  const rows = await db.orm.public.PreviewClip.where({ status: "queued" })
    .select("id")
    .orderBy((c) => c.id.asc())
    .all();
  for (const r of rows) await enqueueClip(r.id);
}

type Wanted = {
  kind: ClipKind;
  mediaId: number;
  seasonNumber: number;
  sourceMediaFileId: number;
  sourceKey: string;
};

async function wantedClips(): Promise<Wanted[]> {
  const out: Wanted[] = [];
  const movieFiles = await db.orm.public.MediaFile.where((m) =>
    and(m.episodeId.isNull(), m.media.some({ type: "movie" })),
  )
    .select("id", "mediaId", "filePath")
    .orderBy((m) => m.id.asc())
    .all();
  const seenMovies = new Set<number>();
  for (const f of movieFiles) {
    if (f.mediaId === null || seenMovies.has(f.mediaId)) continue;
    seenMovies.add(f.mediaId);
    out.push({
      kind: "movie",
      mediaId: f.mediaId,
      seasonNumber: 0,
      sourceMediaFileId: f.id,
      sourceKey: sourceKeyFor(f.filePath),
    });
  }
  const seasonFiles = await db.orm.public.MediaFile.where((m) =>
    m.episode.some((e) => e.season.gte(1)),
  )
    .select("id", "filePath")
    .include("episode", (e) => e.select("mediaId", "season", "episode"))
    .orderBy([(m) => m.episode.episode.asc(), (m) => m.id.asc()])
    .all();
  const seen = new Set<string>();
  for (const f of seasonFiles) {
    if (!f.episode) continue;
    const k = `${f.episode.mediaId}:${f.episode.season}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({
      kind: "season",
      mediaId: f.episode.mediaId,
      seasonNumber: f.episode.season,
      sourceMediaFileId: f.id,
      sourceKey: sourceKeyFor(f.filePath),
    });
  }
  return out;
}

/**
 * Brings clips in line with the library: queues new movies and seasons, requeues
 * clips whose source file was replaced, deletes clips of departed titles, then
 * sweeps orphan and stale temp files. No-op while disabled.
 */
export async function reconcileClips(): Promise<void> {
  const settings = await loadClipSettings();
  if (!settings.enabled) return;
  await assertClipsRootSafe();

  const wanted = await wantedClips();
  const existing = await db.orm.public.PreviewClip.all();
  const have = new Map(
    existing.map((c) => [`${c.mediaId}:${c.seasonNumber}`, c]),
  );

  const fresh = wanted.filter(
    (w) => !have.has(`${w.mediaId}:${w.seasonNumber}`),
  );
  if (fresh.length > 0) {
    await db.orm.public.PreviewClip.createAndCount(
      fresh.map((w) => ({
        kind: w.kind,
        mediaId: w.mediaId,
        seasonNumber: w.seasonNumber,
        sourceMediaFileId: w.sourceMediaFileId,
        sourceKey: w.sourceKey,
      })),
      { onConflict: "skip" },
    );
  }

  const wantedByKey = new Map(
    wanted.map((w) => [`${w.mediaId}:${w.seasonNumber}`, w]),
  );
  // A title that is only between files keeps its clip. Movie clips go with their LibraryMedia row (FK cascade, orphan sweep);
  // a season clip goes once the season has no episodes left in the library.
  const seasonsLeft = new Set(
    (
      await db.orm.public.LibraryEpisode.where((e) => e.season.gte(1))
        .distinct("mediaId", "season")
        .select("mediaId", "season")
        .all()
    ).map((e) => `${e.mediaId}:${e.season}`),
  );
  for (const c of existing) {
    if (
      c.kind === "season" &&
      // A clip being cut is left for the next pass, so its publish never lands on a deleted row.
      c.status !== "running" &&
      !seasonsLeft.has(`${c.mediaId}:${c.seasonNumber}`)
    ) {
      // The row goes after the file, so a failed delete is retried next sweep.
      try {
        await deleteClip(c.id);
      } catch (e) {
        // A non-plain file is never forced; drop the row and let it sit.
        if (!(e instanceof ClipStoreError)) throw e;
        console.warn(
          `[clips] left a non-plain file for clip ${c.id}: ${e.message}`,
        );
      }
      await db.orm.public.PreviewClip.where({ id: c.id }).deleteAndCount();
    }
  }

  // Upgrade rule: re-cut at the stored start only when the source row is gone or its path changed.
  const sources = await db.orm.public.MediaFile.where((m) =>
    m.id.in(
      existing.flatMap((c) =>
        c.sourceMediaFileId ? [c.sourceMediaFileId] : [],
      ),
    ),
  )
    .select("id", "filePath")
    .all();
  const sourceById = new Map(sources.map((s) => [s.id, s.filePath]));
  for (const c of existing) {
    if (
      c.status !== "done" ||
      !wantedByKey.has(`${c.mediaId}:${c.seasonNumber}`)
    )
      continue;
    const path =
      c.sourceMediaFileId === null
        ? undefined
        : sourceById.get(c.sourceMediaFileId);
    if (path === undefined || sourceKeyFor(path) !== c.sourceKey) {
      requireRow(
        await db.orm.public.PreviewClip.whereUnique({ id: c.id }).updateFirst({
          status: "queued",
        }),
      );
    }
  }

  await db.orm.public.PreviewClip.where((c) =>
    and(
      c.status.eq("running"),
      c.updatedAt.lt(new Date(Date.now() - STALE_RUNNING_MS)),
    ),
  ).updateAndCount({ status: "queued" });

  await sweepOrphans(
    async () =>
      new Set(
        (await db.orm.public.PreviewClip.select("id").all()).map((r) => r.id),
      ),
  );
  await sweepStaleTemps(STALE_TEMP_MS);
  await enqueueQueued();
}

export async function retryFailed(): Promise<number> {
  const count = await db.orm.public.PreviewClip.where({
    status: "failed",
  }).updateAndCount({ status: "queued", error: null });
  if ((await loadClipSettings()).enabled) await enqueueQueued();
  return count;
}

/** Only while disabled, so no encode can be writing into the folder being emptied. */
export async function deleteAllClips(): Promise<
  | { ok: true; files: number; bytes: number }
  | { ok: false; reason: "enabled" | "running" }
> {
  if ((await loadClipSettings()).enabled)
    return { ok: false, reason: "enabled" };
  // A job started before disabling may still be encoding into the folder.
  const running = await db.orm.public.PreviewClip.where({
    status: "running",
  }).aggregate((a) => ({ n: a.count() }));
  if (running.n > 0) {
    return { ok: false, reason: "running" };
  }
  await assertClipsRootSafe();
  const removed = await deleteAllClipFiles();
  await db.orm.public.PreviewClip.where(all()).deleteAndCount();
  return { ok: true, files: removed.files, bytes: removed.bytes };
}

export async function recutClip(
  id: number,
  startSec: number,
): Promise<"ok" | "not_found" | "running" | "disabled"> {
  if (!(await loadClipSettings()).enabled) return "disabled";
  const clip = await db.orm.public.PreviewClip.whereUnique({ id }).first();
  if (!clip) return "not_found";
  if (clip.status === "running") return "running";
  const source = clip.sourceMediaFileId
    ? await db.orm.public.MediaFile.whereUnique({
        id: clip.sourceMediaFileId,
      })
        .select("durationSecs")
        .first()
    : null;
  requireRow(
    await db.orm.public.PreviewClip.whereUnique({ id }).updateFirst({
      status: "queued",
      error: null,
      manualStart: true,
      startSec: source?.durationSecs
        ? clampStart(startSec, source.durationSecs)
        : startSec,
    }),
  );
  await enqueueClip(id);
  return "ok";
}

const toSummary = (c: {
  id: number;
  kind: string;
  mediaId: number;
  seasonNumber: number;
  status: string;
  startSec: number | null;
  manualStart: boolean;
  bytes: number | null;
  error: string | null;
  updatedAt: Date;
}): ClipSummary => ({
  id: c.id,
  kind: c.kind as ClipSummary["kind"],
  media_id: c.mediaId,
  season_number: c.seasonNumber,
  status: c.status as ClipSummary["status"],
  start_sec: c.startSec,
  manual_start: c.manualStart,
  bytes: c.bytes,
  error: c.error,
  updated_at: c.updatedAt.toISOString(),
});

export async function clipsForMedia(mediaId: number): Promise<ClipSummary[]> {
  const rows = await db.orm.public.PreviewClip.where({ mediaId })
    .orderBy((c) => c.seasonNumber.asc())
    .all();
  return rows.map(toSummary);
}

/** The clip a TV card maps to; a show without a season gets season 1. */
export async function findClipByTmdb(
  tmdbId: number,
  type: "movie" | "show",
  season: number | undefined,
) {
  return db.orm.public.PreviewClip.where((c) =>
    and(
      c.kind.eq(type === "movie" ? "movie" : "season"),
      c.seasonNumber.eq(type === "movie" ? 0 : (season ?? 1)),
      c.bytes.isNotNull(),
      c.media.some({ tmdbId, type }),
    ),
  )
    .select("id")
    .first();
}

export async function getClipProgress(): Promise<ClipProgress> {
  const [settings, groups, sum, running, failed, recent] = await Promise.all([
    loadClipSettings(),
    db.orm.public.PreviewClip.groupBy("status").aggregate((a) => ({
      n: a.count(),
    })),
    db.orm.public.PreviewClip.aggregate((a) => ({ total: a.sum("bytes") })),
    db.orm.public.PreviewClip.where({ status: "running" })
      .include("media", (m) => m.select("title"))
      .first(),
    db.orm.public.PreviewClip.where({ status: "failed" })
      .include("media", (m) => m.select("title"))
      .orderBy((c) => c.updatedAt.desc())
      .limit(20)
      .all(),
    db.orm.public.PreviewClip.where((c) =>
      and(
        c.status.eq("done"),
        c.startedAt.isNotNull(),
        c.finishedAt.isNotNull(),
      ),
    )
      .select("startedAt", "finishedAt")
      .orderBy((c) => c.finishedAt.desc())
      .limit(20)
      .all(),
  ]);
  const n = (s: string) => groups.find((g) => g.status === s)?.n ?? 0;
  const left = n("queued") + n("running");
  const durations = recent.map(
    (r) => (r.finishedAt!.getTime() - r.startedAt!.getTime()) / 1000,
  );
  const avg = durations.length
    ? durations.reduce((a, b) => a + b, 0) / durations.length
    : null;
  const item = (c: NonNullable<typeof running>) => ({
    clip_id: c.id,
    kind: c.kind as ClipKind,
    title: requireRow(c.media).title,
    season_number: c.kind === "season" ? c.seasonNumber : null,
  });
  return {
    settings,
    done: n("done"),
    left,
    failed: n("failed"),
    total_bytes: sum.total ?? 0,
    running: running ? item(running) : null,
    eta_seconds: avg === null || left === 0 ? null : Math.round(avg * left),
    failed_items: failed.map(
      (c): ClipFailedItem => ({ ...item(c), error: c.error }),
    ),
  };
}
