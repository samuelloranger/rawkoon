import { db } from "@rawkoon/api/db/kysely";
import { resolveActiveAdapter } from "@rawkoon/api/services/downloadClient/registry";
import {
  governingProgress,
  resolveIndexerRule,
  statsOf,
} from "@rawkoon/api/services/seeding/seedPolicy";
import type { ManualReleaseResult } from "@rawkoon/api/services/seeding/seedSweep";
import {
  loadSeedContext,
  releaseTorrentNow,
} from "@rawkoon/api/services/seeding/seedSweep";
import { transcodeDispatcher } from "@rawkoon/api/services/transcode/index";
import { tmpPathFor } from "@rawkoon/api/services/transcode/outputPath";
import { nodeSwapFs, type SwapFs } from "@rawkoon/api/services/transcode/swap";
import { remapPath } from "@rawkoon/api/utils/medias/mediainfoScanner";

export type FreeSourceResult =
  | { status: "ok"; torrents: number; freedBytes: number; skipped: number }
  | { status: "unavailable" }
  | { status: "not_found" }
  | { status: "not_done" };

export type FreeSourcePreview =
  | { status: "ok"; torrents: number; privateUnmet: number }
  | { status: "not_found" }
  | { status: "not_done" };

/** A held torrent as the confirmation needs it: private tracker, target not reached. */
export interface HeldTorrent {
  hash: string;
  isPrivate: boolean;
  targetMet: boolean;
}

export interface FreeSourceDeps {
  loadJob(id: number): Promise<{
    status: string;
    mediaId: number | null;
    episodeId: number | null;
  } | null>;
  heldHashes(mediaId: number, episodeId: number | null): Promise<string[]>;
  inspect(mediaId: number, episodeId: number | null): Promise<HeldTorrent[]>;
  release(hash: string): Promise<ManualReleaseResult>;
  /** Nothing holds the old file any more, so the history row stops saying it is sharing. */
  markFreed(jobId: number): Promise<void>;
}

async function heldRows(mediaId: number, episodeId: number | null) {
  const rows = await db
    .selectFrom("download_history")
    .select(["torrent_hash", "indexer"])
    .where("media_id", "=", mediaId)
    // A season pack row has no episode of its own; it still holds this file.
    .$if(episodeId != null, (q) =>
      q.where((eb) =>
        eb.or([
          eb("episode_id", "=", episodeId!),
          eb("episode_id", "is", null),
        ]),
      ),
    )
    .where("completed_at", "is not", null)
    .where("failed", "=", false)
    .where("seed_released_at", "is", null)
    .where("torrent_hash", "is not", null)
    .execute();
  return rows.flatMap((r) =>
    r.torrent_hash
      ? [{ hash: r.torrent_hash.trim().toLowerCase(), indexer: r.indexer }]
      : [],
  );
}

const defaultFreeDeps: FreeSourceDeps = {
  loadJob: async (id) => {
    const row = await db
      .selectFrom("transcode_jobs")
      .leftJoin("media_files", "media_files.id", "transcode_jobs.media_file_id")
      .select([
        "transcode_jobs.status",
        "transcode_jobs.media_id",
        "media_files.episode_id",
      ])
      .where("transcode_jobs.id", "=", id)
      .executeTakeFirst();
    return row
      ? {
          status: row.status,
          mediaId: row.media_id,
          episodeId: row.episode_id ?? null,
        }
      : null;
  },
  heldHashes: async (mediaId, episodeId) => [
    ...new Set((await heldRows(mediaId, episodeId)).map((r) => r.hash)),
  ],
  inspect: async (mediaId, episodeId) => {
    const rows = await heldRows(mediaId, episodeId);
    const [ctx, adapter] = await Promise.all([
      loadSeedContext(),
      resolveActiveAdapter().then((a) => a?.adapter ?? null),
    ]);
    const torrents = adapter
      ? await adapter.listTorrents().catch(() => [])
      : [];
    const byHash = new Map(torrents.map((t) => [t.hash.toLowerCase(), t]));
    const groups = new Map<string, Array<string | null>>();
    for (const r of rows)
      groups.set(r.hash, [...(groups.get(r.hash) ?? []), r.indexer]);
    return [...groups].flatMap(([hash, indexers]) => {
      const torrent = byHash.get(hash);
      // Not in the client any more: nothing left to cut short.
      if (!torrent) return [];
      const resolved = indexers.map((i) => resolveIndexerRule(i, ctx));
      const progress = governingProgress(
        statsOf(torrent),
        resolved.map((x) => x.rule),
      );
      return [
        {
          hash,
          isPrivate: resolved.some((x) => x.isPrivate),
          targetMet: progress.met,
        },
      ];
    });
  },
  release: (hash) => releaseTorrentNow(hash),
  markFreed: async (jobId) => {
    await db
      .updateTable("transcode_jobs")
      .set({ source_nlink: 1 })
      .where("id", "=", jobId)
      .returning("id")
      .executeTakeFirstOrThrow();
  },
};

/** What Free space would remove, so the confirmation can warn about private trackers. */
export async function previewFreeSource(
  jobId: number,
  deps: FreeSourceDeps = defaultFreeDeps,
): Promise<FreeSourcePreview> {
  const job = await deps.loadJob(jobId);
  if (!job) return { status: "not_found" };
  if (job.status !== "done" || job.mediaId == null)
    return { status: "not_done" };
  const held = await deps.inspect(job.mediaId, job.episodeId);
  return {
    status: "ok",
    torrents: held.length,
    privateUnmet: held.filter((h) => h.isPrivate && !h.targetMet).length,
  };
}

/**
 * "Free space" on a finished re-encode: remove the torrents still holding the
 * old file from the download client, deleting their data unless another
 * torrent shares it. The library copy is a hardlink, so it stays. Torrents the
 * user added themselves are left alone (counted as skipped).
 */
export async function freeSeededSource(
  jobId: number,
  deps: FreeSourceDeps = defaultFreeDeps,
): Promise<FreeSourceResult> {
  const job = await deps.loadJob(jobId);
  if (!job) return { status: "not_found" };
  if (job.status !== "done" || job.mediaId == null)
    return { status: "not_done" };
  let torrents = 0;
  let freedBytes = 0;
  let skipped = 0;
  for (const hash of await deps.heldHashes(job.mediaId, job.episodeId)) {
    const r = await deps.release(hash);
    if (r.status === "released") {
      torrents++;
      freedBytes += r.freedBytes ?? 0;
    } else if (r.status === "unavailable") {
      // Not "nothing to free": the client is down, so nothing was checked.
      return { status: "unavailable" };
    } else if (r.status !== "not_found") {
      // Adopted (the user's own) or still downloading: left in place.
      skipped++;
    }
  }
  // Only claim the space is free when no torrent was left holding it.
  if (skipped === 0) await deps.markFreed(jobId);
  return { status: "ok", torrents, freedBytes, skipped };
}

export type DiscardResult =
  | { status: "ok"; freedBytes: number }
  | { status: "not_found" }
  | { status: "not_failed" }
  | { status: "busy" };

export interface DiscardDeps {
  loadJob(id: number): Promise<{
    status: string;
    mediaFileId: number | null;
    filePath: string | null;
  } | null>;
  encodingFileId(): number | null;
  fs: Pick<SwapFs, "size" | "unlink">;
  mapPath(path: string): string;
  deleteRow(id: number): Promise<void>;
}

const defaultDiscardDeps: DiscardDeps = {
  loadJob: async (id) => {
    const row = await db
      .selectFrom("transcode_jobs")
      .leftJoin("media_files", "media_files.id", "transcode_jobs.media_file_id")
      .select([
        "transcode_jobs.status",
        "transcode_jobs.media_file_id",
        "media_files.file_path",
      ])
      .where("transcode_jobs.id", "=", id)
      .executeTakeFirst();
    return row
      ? {
          status: row.status,
          mediaFileId: row.media_file_id,
          filePath: row.file_path ?? null,
        }
      : null;
  },
  encodingFileId: () => transcodeDispatcher.encodingFileId(),
  fs: nodeSwapFs,
  mapPath: remapPath,
  deleteRow: async (id) => {
    await db
      .deleteFrom("transcode_jobs")
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  },
};

/**
 * Deletes a failed or cancelled re-encode from the history along with the
 * partial output it left next to the source. Never touches the source or a
 * finished output.
 */
export async function discardFailedJob(
  jobId: number,
  deps: DiscardDeps = defaultDiscardDeps,
): Promise<DiscardResult> {
  const job = await deps.loadJob(jobId);
  if (!job) return { status: "not_found" };
  if (job.status !== "failed" && job.status !== "cancelled")
    return { status: "not_failed" };
  let freedBytes = 0;
  if (job.filePath) {
    // Another job encoding this file owns that temp file right now.
    if (job.mediaFileId != null && deps.encodingFileId() === job.mediaFileId)
      return { status: "busy" };
    const tmp = tmpPathFor(deps.mapPath(job.filePath));
    const size = await deps.fs.size(tmp);
    if (size != null) {
      await deps.fs.unlink(tmp);
      freedBytes = size;
    }
  }
  await deps.deleteRow(jobId);
  return { status: "ok", freedBytes };
}
