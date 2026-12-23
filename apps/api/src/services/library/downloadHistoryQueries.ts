import { db } from "@rawkoon/api/db/client";

export type DownloadHistoryListQuery = {
  page?: number;
  limit?: number;
  status?: "all" | "completed" | "failed" | "active";
  days?: number;
};

export async function listDownloadHistory(query: DownloadHistoryListQuery) {
  const page = Math.max(1, query.page ?? 1);
  const limit = Math.min(100, Math.max(1, query.limit ?? 25));
  const { status, days } = query;

  const since =
    days && days > 0 ? new Date(Date.now() - days * 86_400_000) : null;
  // Each optional filter applies only when it is set; the count reuses the same filters.
  const filtered = () =>
    db.orm.public.DownloadHistory.with(
      (q) =>
        status === "completed" &&
        q.where((d) => d.completedAt.isNotNull()).where({ failed: false }),
    )
      .with((q) => status === "failed" && q.where({ failed: true }))
      .with(
        (q) =>
          status === "active" &&
          q.where((d) => d.completedAt.isNull()).where({ failed: false }),
      )
      .with((q) => since !== null && q.where((d) => d.grabbedAt.gte(since)));

  const [items, total] = await Promise.all([
    filtered()
      .orderBy((d) => d.grabbedAt.desc())
      .offset((page - 1) * limit)
      .limit(limit)
      .include("media", (m) => m.select("id", "title", "type"))
      .all(),
    filtered()
      .aggregate((a) => ({ n: a.count() }))
      .then((r) => r.n),
  ]);

  return {
    items: items.map((h) => ({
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
      media_title: h.media?.title ?? null,
      media_type: h.media?.type ?? null,
    })),
    total,
    page,
    limit,
    has_more: page * limit < total,
  };
}

export async function getDownloadHistoryStats() {
  const fourteenDaysAgo = new Date(Date.now() - 14 * 86_400_000);

  const [total, completed, failed, byIndexer, recentGrabs] = await Promise.all([
    db.orm.public.DownloadHistory.aggregate((a) => ({ n: a.count() })).then(
      (r) => r.n,
    ),
    db.orm.public.DownloadHistory.where((d) => d.completedAt.isNotNull())
      .where({ failed: false })
      .aggregate((a) => ({ n: a.count() }))
      .then((r) => r.n),
    db.orm.public.DownloadHistory.where({ failed: true })
      .aggregate((a) => ({ n: a.count() }))
      .then((r) => r.n),
    // The ORM cannot sort groups by a count, so the top-5 query stays SQL.
    db.query(
      db.raw.sql`
    SELECT indexer, COUNT(id) AS n FROM download_history
    GROUP BY indexer ORDER BY n DESC LIMIT 5`
        .returnsRow({
          indexer: { codecId: "pg/text@1", nullable: true },
          n: "pg/int8number@1",
        })
        .build(),
    ),
    db.orm.public.DownloadHistory.where((d) => d.grabbedAt.gte(fourteenDaysAgo))
      .select("grabbedAt")
      .all(),
  ]);

  const active = Math.max(0, total - completed - failed);
  const successRate =
    completed + failed > 0
      ? Math.round((completed / (completed + failed)) * 100)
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
    total_grabs: total,
    completed_grabs: completed,
    failed_grabs: failed,
    active_grabs: active,
    success_rate: successRate,
    top_indexers: byIndexer.map((r) => ({
      name: r.indexer ?? "Unknown",
      count: r.n,
    })),
    grabs_by_day: Array.from(dayMap.entries()).map(([date, count]) => ({
      date,
      count,
    })),
  };
}
