import type { SelectQueryBuilder } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";

export type DownloadHistoryListQuery = {
  page?: number;
  limit?: number;
  status?: "all" | "completed" | "failed" | "active";
  days?: number;
};

/** The list's filters, applied to a query on download_history. */
function withFilters<O>(
  query: SelectQueryBuilder<DB, "download_history", O>,
  status: DownloadHistoryListQuery["status"],
  since: Date | undefined,
) {
  let filtered = query;
  if (status === "completed") {
    filtered = filtered
      .where("completed_at", "is not", null)
      .where("failed", "=", false);
  } else if (status === "failed") {
    filtered = filtered.where("failed", "=", true);
  } else if (status === "active") {
    filtered = filtered
      .where("completed_at", "is", null)
      .where("failed", "=", false);
  }
  if (since) {
    filtered = filtered.where("grabbed_at", ">=", since);
  }
  return filtered;
}

export async function listDownloadHistory(query: DownloadHistoryListQuery) {
  const page = Math.max(1, query.page ?? 1);
  const limit = Math.min(100, Math.max(1, query.limit ?? 25));
  const { status, days } = query;
  const since =
    days && days > 0 ? new Date(Date.now() - days * 86_400_000) : undefined;

  const [rows, total] = await Promise.all([
    withFilters(
      db
        .selectFrom("download_history")
        .select([
          "id",
          "release_title as releaseTitle",
          "indexer",
          "torrent_hash as torrentHash",
          "grabbed_at as grabbedAt",
          "completed_at as completedAt",
          "failed",
          "fail_reason as failReason",
          "episode_id as episodeId",
          "post_process_error as postProcessError",
          "post_process_destination_path as postProcessDestinationPath",
          "ai_picked as aiPicked",
          "media_id as mediaId",
        ]),
      status,
      since,
    )
      .orderBy("grabbed_at", "desc")
      .offset((page - 1) * limit)
      .limit(limit)
      .execute(),
    withFilters(
      db
        .selectFrom("download_history")
        .select((eb) => eb.fn.countAll().as("n")),
      status,
      since,
    ).executeTakeFirstOrThrow(),
  ]);
  const mediaIds = rows.flatMap((h) => (h.mediaId == null ? [] : [h.mediaId]));
  const media = await db
    .selectFrom("library_media")
    .select(["id", "title", "type"])
    .where("id", "in", mediaIds)
    .execute();
  const mediaById = new Map(media.map((m) => [m.id, m]));

  return {
    items: rows.map((h) => {
      const m = h.mediaId == null ? undefined : mediaById.get(h.mediaId);
      return {
        id: h.id,
        release_title: h.releaseTitle,
        indexer: h.indexer,
        torrent_hash: h.torrentHash,
        grabbed_at: h.grabbedAt.toISOString(),
        completed_at: h.completedAt?.toISOString() ?? null,
        failed: h.failed,
        fail_reason: h.failReason,
        episode_id: h.episodeId,
        post_process_error: h.postProcessError,
        post_process_destination_path: h.postProcessDestinationPath,
        ai_picked: h.aiPicked,
        media_id: h.mediaId,
        media_title: m?.title ?? null,
        media_type: m?.type ?? null,
      };
    }),
    total: Number(total.n),
    page,
    limit,
    has_more: page * limit < Number(total.n),
  };
}

export async function getDownloadHistoryStats() {
  const fourteenDaysAgo = new Date(Date.now() - 14 * 86_400_000);

  const [total, completed, failed, byIndexer, recentGrabs] = await Promise.all([
    db
      .selectFrom("download_history")
      .select((eb) => eb.fn.countAll().as("n"))
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("download_history")
      .select((eb) => eb.fn.countAll().as("n"))
      .where("completed_at", "is not", null)
      .where("failed", "=", false)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("download_history")
      .select((eb) => eb.fn.countAll().as("n"))
      .where("failed", "=", true)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("download_history")
      .select((eb) => ["indexer", eb.fn.countAll().as("count")])
      .groupBy("indexer")
      .orderBy("count", "desc")
      .limit(5)
      .execute(),
    db
      .selectFrom("download_history")
      .select("grabbed_at as grabbedAt")
      .where("grabbed_at", ">=", fourteenDaysAgo)
      .execute(),
  ]);
  const totalGrabs = Number(total.n);
  const completedGrabs = Number(completed.n);
  const failedGrabs = Number(failed.n);

  const active = Math.max(0, totalGrabs - completedGrabs - failedGrabs);
  const successRate =
    completedGrabs + failedGrabs > 0
      ? Math.round((completedGrabs / (completedGrabs + failedGrabs)) * 100)
      : null;

  const dayMap = new Map<string, number>();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000);
    dayMap.set(d.toISOString().slice(0, 10), 0);
  }
  for (const g of recentGrabs) {
    const key = g.grabbedAt.toISOString().slice(0, 10);
    if (dayMap.has(key)) dayMap.set(key, (dayMap.get(key) ?? 0) + 1);
  }

  return {
    total_grabs: totalGrabs,
    completed_grabs: completedGrabs,
    failed_grabs: failedGrabs,
    active_grabs: active,
    success_rate: successRate,
    top_indexers: byIndexer.map((r) => ({
      name: r.indexer ?? "Unknown",
      count: Number(r.count),
    })),
    grabs_by_day: Array.from(dayMap.entries()).map(([date, count]) => ({
      date,
      count,
    })),
  };
}
