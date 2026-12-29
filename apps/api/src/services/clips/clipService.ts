import type {
  ClipFailedItem,
  ClipKind,
  ClipProgress,
  ClipSettings,
  ClipSummary,
} from "@rawkoon/shared/types";
import { db } from "@rawkoon/api/db/kysely";
import { chunks } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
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
  const s = await db
    .insertInto("clipSettings")
    .values({ id: 1, updatedAt: new Date() })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        id: 1,
        updatedAt: (eb) => eb.ref("clipSettings.updatedAt"),
      }),
    )
    .returning(["enabled", "paused"])
    .executeTakeFirstOrThrow();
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
  const { numUpdatedRows } = await touch(db, "previewClips")
    .set({ status: "queued" })
    .where("status", "=", "running")
    .where("updatedAt", "<", processStart)
    .executeTakeFirstOrThrow();
  const count = Number(numUpdatedRows);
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
  const s = await touch(db, "clipSettings")
    .set(patch)
    .where("id", "=", 1)
    .returning(["enabled", "paused"])
    .executeTakeFirstOrThrow();
  await syncQueuePause();
  if (s.enabled && !before.enabled) await reconcileClips();
  return { enabled: s.enabled, paused: s.paused };
}

export async function enqueueClip(clipId: number): Promise<void> {
  await (await queue()).add("cut", { clipId }, { jobId: `clip-${clipId}` });
}

async function enqueueQueued(): Promise<void> {
  const rows = await db
    .selectFrom("previewClips")
    .select("id")
    .where("status", "=", "queued")
    .orderBy("id", "asc")
    .execute();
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
  const movieFiles = await db
    .selectFrom("mediaFiles")
    .innerJoin("libraryMedia as m", "m.id", "mediaFiles.mediaId")
    .select(["mediaFiles.id", "mediaFiles.mediaId", "mediaFiles.filePath"])
    .where("mediaFiles.episodeId", "is", null)
    .where("m.type", "=", "movie")
    .orderBy("mediaFiles.id", "asc")
    .execute();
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
  const seasonFiles = await db
    .selectFrom("mediaFiles")
    .innerJoin("libraryEpisodes as e", "e.id", "mediaFiles.episodeId")
    .select(["mediaFiles.id", "mediaFiles.filePath", "e.mediaId", "e.season"])
    .where("e.season", ">=", 1)
    .orderBy("e.episode", "asc")
    .orderBy("mediaFiles.id", "asc")
    .execute();
  const seen = new Set<string>();
  for (const f of seasonFiles) {
    const k = `${f.mediaId}:${f.season}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({
      kind: "season",
      mediaId: f.mediaId,
      seasonNumber: f.season,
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
  const existing = await db.selectFrom("previewClips").selectAll().execute();
  const have = new Map(
    existing.map((c) => [`${c.mediaId}:${c.seasonNumber}`, c]),
  );

  const fresh = wanted.filter(
    (w) => !have.has(`${w.mediaId}:${w.seasonNumber}`),
  );
  if (fresh.length > 0) {
    const now = new Date();
    const rows = fresh.map((w) => ({
      kind: w.kind,
      mediaId: w.mediaId,
      seasonNumber: w.seasonNumber,
      sourceMediaFileId: w.sourceMediaFileId,
      sourceKey: w.sourceKey,
      updatedAt: now,
    }));
    for (const part of chunks(rows)) {
      await db
        .insertInto("previewClips")
        .values(part)
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
  }

  const wantedByKey = new Map(
    wanted.map((w) => [`${w.mediaId}:${w.seasonNumber}`, w]),
  );
  // A title that is only between files keeps its clip. Movie clips go with their LibraryMedia row (FK cascade, orphan sweep);
  // a season clip goes once the season has no episodes left in the library.
  const seasonsLeft = new Set(
    (
      await db
        .selectFrom("libraryEpisodes")
        .select(["mediaId", "season"])
        .distinct()
        .where("season", ">=", 1)
        .execute()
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
      await db.deleteFrom("previewClips").where("id", "=", c.id).execute();
    }
  }

  // Upgrade rule: re-cut at the stored start only when the source row is gone or its path changed.
  const sources = await db
    .selectFrom("mediaFiles")
    .select(["id", "filePath"])
    .where(
      "id",
      "in",
      existing.flatMap((c) =>
        c.sourceMediaFileId ? [c.sourceMediaFileId] : [],
      ),
    )
    .execute();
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
      await touch(db, "previewClips")
        .set({ status: "queued" })
        .where("id", "=", c.id)
        .returning("id")
        .executeTakeFirstOrThrow();
    }
  }

  await touch(db, "previewClips")
    .set({ status: "queued" })
    .where("status", "=", "running")
    .where("updatedAt", "<", new Date(Date.now() - STALE_RUNNING_MS))
    .executeTakeFirstOrThrow();

  await sweepOrphans(
    async () =>
      new Set(
        (await db.selectFrom("previewClips").select("id").execute()).map(
          (r) => r.id,
        ),
      ),
  );
  await sweepStaleTemps(STALE_TEMP_MS);
  await enqueueQueued();
}

export async function retryFailed(): Promise<number> {
  const { numUpdatedRows } = await touch(db, "previewClips")
    .set({ status: "queued", error: null })
    .where("status", "=", "failed")
    .executeTakeFirstOrThrow();
  if ((await loadClipSettings()).enabled) await enqueueQueued();
  return Number(numUpdatedRows);
}

/** Only while disabled, so no encode can be writing into the folder being emptied. */
export async function deleteAllClips(): Promise<
  | { ok: true; files: number; bytes: number }
  | { ok: false; reason: "enabled" | "running" }
> {
  if ((await loadClipSettings()).enabled)
    return { ok: false, reason: "enabled" };
  // A job started before disabling may still be encoding into the folder.
  const { count } = await db
    .selectFrom("previewClips")
    .select((eb) => eb.fn.countAll().as("count"))
    .where("status", "=", "running")
    .executeTakeFirstOrThrow();
  if (Number(count) > 0) {
    return { ok: false, reason: "running" };
  }
  await assertClipsRootSafe();
  const removed = await deleteAllClipFiles();
  await db.deleteFrom("previewClips").execute();
  return { ok: true, files: removed.files, bytes: removed.bytes };
}

export async function recutClip(
  id: number,
  startSec: number,
): Promise<"ok" | "not_found" | "running" | "disabled"> {
  if (!(await loadClipSettings()).enabled) return "disabled";
  const row = await db
    .selectFrom("previewClips")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row) return "not_found";
  const clip = row;
  if (clip.status === "running") return "running";
  const source = clip.sourceMediaFileId
    ? await db
        .selectFrom("mediaFiles")
        .select("durationSecs")
        .where("id", "=", clip.sourceMediaFileId)
        .executeTakeFirst()
    : null;
  await touch(db, "previewClips")
    .set({
      status: "queued",
      error: null,
      manualStart: true,
      startSec: source?.durationSecs
        ? clampStart(startSec, source.durationSecs)
        : startSec,
    })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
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
  const rows = await db
    .selectFrom("previewClips")
    .selectAll()
    .where("mediaId", "=", mediaId)
    .orderBy("seasonNumber", "asc")
    .execute();
  return rows.map((row) => toSummary(row));
}

/** The clip a TV card maps to; a show without a season gets season 1. */
export async function findClipByTmdb(
  tmdbId: number,
  type: "movie" | "show",
  season: number | undefined,
) {
  const clip = await db
    .selectFrom("previewClips")
    .innerJoin("libraryMedia as m", "m.id", "previewClips.mediaId")
    .select("previewClips.id")
    .where("previewClips.kind", "=", type === "movie" ? "movie" : "season")
    .where(
      "previewClips.seasonNumber",
      "=",
      type === "movie" ? 0 : (season ?? 1),
    )
    .where("previewClips.bytes", "is not", null)
    .where("m.tmdbId", "=", tmdbId)
    .where("m.type", "=", type)
    .limit(1)
    .executeTakeFirst();
  return clip ?? null;
}

/** Clips with their media title, for the progress view. */
const clipWithTitle = () =>
  db
    .selectFrom("previewClips")
    .innerJoin("libraryMedia as m", "m.id", "previewClips.mediaId")
    .select([
      "previewClips.id",
      "previewClips.kind",
      "previewClips.seasonNumber",
      "previewClips.error",
      "m.title as mediaTitle",
    ]);

export async function getClipProgress(): Promise<ClipProgress> {
  const [settings, groups, sum, running, failed, recent] = await Promise.all([
    loadClipSettings(),
    db
      .selectFrom("previewClips")
      .select(["status"])
      .select((eb) => eb.fn.countAll().as("count"))
      .groupBy("status")
      .execute(),
    db
      .selectFrom("previewClips")
      .select((eb) => eb.fn.sum("bytes").as("total"))
      .executeTakeFirstOrThrow(),
    clipWithTitle()
      .where("previewClips.status", "=", "running")
      .orderBy("previewClips.id", "asc")
      .limit(1)
      .executeTakeFirst(),
    clipWithTitle()
      .where("previewClips.status", "=", "failed")
      .orderBy("previewClips.updatedAt", "desc")
      .limit(20)
      .execute(),
    db
      .selectFrom("previewClips")
      .select(["startedAt", "finishedAt"])
      .where("status", "=", "done")
      .where("startedAt", "is not", null)
      .where("finishedAt", "is not", null)
      .orderBy("finishedAt", "desc")
      .limit(20)
      .execute(),
  ]);
  const n = (s: string) =>
    Number(groups.find((g) => g.status === s)?.count ?? 0);
  const left = n("queued") + n("running");
  const durations = recent.map(
    (r) => (r.finishedAt!.getTime() - r.startedAt!.getTime()) / 1000,
  );
  const avg = durations.length
    ? durations.reduce((a, b) => a + b, 0) / durations.length
    : null;
  const item = (c: {
    id: number;
    kind: string;
    seasonNumber: number;
    mediaTitle: string;
  }) => ({
    clip_id: c.id,
    kind: c.kind as ClipKind,
    title: c.mediaTitle,
    season_number: c.kind === "season" ? c.seasonNumber : null,
  });
  return {
    settings,
    done: n("done"),
    left,
    failed: n("failed"),
    total_bytes: Number(sum.total ?? 0),
    running: running ? item(running) : null,
    eta_seconds: avg === null || left === 0 ? null : Math.round(avg * left),
    failed_items: failed.map(
      (c): ClipFailedItem => ({ ...item(c), error: c.error }),
    ),
  };
}
