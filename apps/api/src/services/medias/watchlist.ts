import { db } from "@rawkoon/api/db/client";

// Prisma 8 reads and writes the @db.Date column as "YYYY-MM-DD"; these keep the Date the callers expect.
const toYmd = (d: Date | null): string | null =>
  d === null ? null : d.toISOString().slice(0, 10);
const fromYmd = <T extends { movieReleaseDate: string | null }>(row: T) => ({
  ...row,
  movieReleaseDate:
    row.movieReleaseDate === null ? null : new Date(row.movieReleaseDate),
});

export async function listWatchlistItems(userId: string) {
  const rows = await db.orm.public.WatchlistItem.where({ userId })
    .orderBy((w) => w.addedAt.desc())
    .all();
  return rows.map(fromYmd);
}

export async function upsertWatchlistItem(input: {
  userId: string;
  tmdbId: number;
  mediaType: string;
  title: string;
  posterUrl: string | null;
  overview: string | null;
  releaseYear: number | null;
  voteAverage: number | null;
  isMovie: boolean;
  movieDate: Date | null;
  releaseDateProvided: boolean;
}) {
  const { userId, tmdbId, mediaType, isMovie, movieDate } = input;
  const row = await db.orm.public.WatchlistItem.upsert({
    create: {
      userId,
      tmdbId,
      mediaType,
      title: input.title,
      posterUrl: input.posterUrl,
      overview: input.overview,
      releaseYear: input.releaseYear,
      voteAverage: input.voteAverage,
      movieReleaseDate: isMovie ? toYmd(movieDate) : null,
      releaseReminderSentFor: null,
    },
    update: {
      ...(isMovie && input.releaseDateProvided
        ? {
            movieReleaseDate: toYmd(movieDate),
            releaseReminderSentFor: null,
          }
        : {}),
    },
    conflictOn: ["userId", "tmdbId", "mediaType"],
  });
  return fromYmd(row);
}

export async function deleteWatchlistItems(
  userId: string,
  tmdbId: number,
  mediaType: string,
) {
  return {
    count: await db.orm.public.WatchlistItem.where({
      userId,
      tmdbId,
      mediaType,
    }).deleteAndCount(),
  };
}

export async function findWatchlistItemId(
  userId: string,
  tmdbId: number,
  mediaType: string,
): Promise<number | null> {
  // The composite unique key is not accepted by whereUnique(), so filter on its fields.
  const item = await db.orm.public.WatchlistItem.where({
    userId,
    tmdbId,
    mediaType,
  })
    .select("id")
    .first();
  return item?.id ?? null;
}
