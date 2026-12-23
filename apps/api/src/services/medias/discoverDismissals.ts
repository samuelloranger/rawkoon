import { db } from "@rawkoon/api/db/client";

export type DismissalType = "movie" | "tv";

export function dismissDiscoverTitle(
  userId: string,
  tmdbId: number,
  mediaType: DismissalType,
) {
  return db.orm.public.DiscoverDismissal.upsert({
    create: { userId, tmdbId, mediaType },
    update: {},
    conflictOn: ["userId", "tmdbId", "mediaType"],
  });
}

export async function undoDiscoverDismissal(
  userId: string,
  tmdbId: number,
  mediaType: DismissalType,
) {
  return {
    count: await db.orm.public.DiscoverDismissal.where({
      userId,
      tmdbId,
      mediaType,
    }).deleteAndCount(),
  };
}
