import { db } from "@rawkoon/api/db/kysely";
import type { PendingReleaseItem } from "@rawkoon/shared/types";

export async function listPendingReleaseItems(): Promise<PendingReleaseItem[]> {
  // One scan in the same order as before, then the media titles by id.
  const scanned = await db
    .selectFrom("pending_releases")
    .select([
      "target_key as targetKey",
      "media_id as mediaId",
      "episode_id as episodeId",
      "season",
      "score",
      "release_title as releaseTitle",
      "grab_after as grabAfter",
    ])
    .orderBy("grab_after", "asc")
    .orderBy("score", "desc")
    .execute();
  const mediaById = new Map(
    (
      await db
        .selectFrom("library_media")
        .select(["id", "title", "poster_url as posterUrl"])
        .where(
          "id",
          "in",
          scanned.map((r) => r.mediaId),
        )
        .execute()
    ).map((m) => [m.id, m]),
  );
  const rows = scanned.flatMap((r) => {
    const media = mediaById.get(r.mediaId);
    return media
      ? [
          {
            targetKey: r.targetKey,
            mediaId: r.mediaId,
            episodeId: r.episodeId,
            season: r.season,
            score: r.score,
            releaseTitle: r.releaseTitle,
            grabAfter: r.grabAfter,
            media: { title: media.title, posterUrl: media.posterUrl },
          },
        ]
      : [];
  });
  const episodeIds = [
    ...new Set(rows.flatMap((r) => (r.episodeId == null ? [] : [r.episodeId]))),
  ];
  const episodes = episodeIds.length
    ? await db
        .selectFrom("library_episodes")
        .select(["id", "season", "episode"])
        .where("id", "in", episodeIds)
        .execute()
    : [];
  const episodeById = new Map(episodes.map((e) => [e.id, e]));

  const byTarget = new Map<string, PendingReleaseItem>();
  for (const r of rows) {
    const existing = byTarget.get(r.targetKey);
    if (existing) {
      existing.candidate_count++;
      continue;
    }
    const ep = r.episodeId != null ? episodeById.get(r.episodeId) : null;
    byTarget.set(r.targetKey, {
      target_key: r.targetKey,
      media_id: r.mediaId,
      media_title: r.media.title,
      poster_url: r.media.posterUrl,
      season: ep?.season ?? r.season,
      episode: ep?.episode ?? null,
      release_title: r.releaseTitle,
      candidate_count: 1,
      grab_after: r.grabAfter.toISOString(),
    });
  }
  const bestScore = new Map<string, number>();
  for (const r of rows) {
    const item = byTarget.get(r.targetKey)!;
    if (r.score > (bestScore.get(r.targetKey) ?? -Infinity)) {
      bestScore.set(r.targetKey, r.score);
      item.release_title = r.releaseTitle;
    }
  }
  return [...byTarget.values()];
}

/** Pulls the hold window forward; returns how many candidates matched. */
export async function releaseHeldTarget(targetKey: string): Promise<number> {
  const moved = await db
    .updateTable("pending_releases")
    .set({ grab_after: new Date() })
    .where("target_key", "=", targetKey)
    .executeTakeFirstOrThrow();
  return Number(moved.numUpdatedRows);
}
