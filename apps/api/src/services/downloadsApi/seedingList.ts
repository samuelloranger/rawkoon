import { db } from "@rawkoon/api/db/kysely";
import type { NormalizedTorrent } from "@rawkoon/api/services/downloadClient/types";
import {
  defaultSweepDeps,
  loadSeedContext,
  previewSeedRelease,
} from "@rawkoon/api/services/seeding/seedSweep";
import {
  buildSeedingTorrents,
  supersededIds,
} from "@rawkoon/api/services/seeding/seedingView";
import type { ReleasedTorrent, SeedReleaseReason } from "@rawkoon/shared/types";

const RELEASE_REASONS_SHOWN: SeedReleaseReason[] = [
  "target_met",
  "manual",
  "move_mode",
];

export async function loadSeedingView(
  torrents: NormalizedTorrent[],
  preview: boolean,
) {
  const [enabled, ctx, rows] = await Promise.all([
    defaultSweepDeps.isEnabled(),
    loadSeedContext(),
    // One scan of the grabs, as before; media and editions are fetched by id below, so row order is unchanged.
    db
      .selectFrom("download_history")
      .select([
        "id",
        "torrent_hash as torrentHash",
        "indexer",
        "grabbed_at as grabbedAt",
        "media_id as mediaId",
        "episode_id as episodeId",
        "book_edition_id as bookEditionId",
      ])
      .where("completed_at", "is not", null)
      .where("failed", "=", false)
      .where("seed_released_at", "is", null)
      .where("torrent_hash", "is not", null)
      .execute(),
  ]);
  const mediaById = new Map(
    (
      await db
        .selectFrom("library_media")
        .select(["id", "title", "year", "poster_url as posterUrl", "type"])
        .where(
          "id",
          "in",
          rows.flatMap((r) => (r.mediaId != null ? [r.mediaId] : [])),
        )
        .execute()
    ).map((m) => [m.id, m]),
  );
  const editionById = new Map(
    (
      await db
        .selectFrom("book_editions as be")
        .innerJoin("library_books as lb", "lb.id", "be.book_id")
        .select([
          "be.id",
          "be.kind",
          "lb.id as bookId",
          "lb.title as bookTitle",
          "lb.cover_url as bookCoverUrl",
        ])
        .where(
          "be.id",
          "in",
          rows.flatMap((r) =>
            r.bookEditionId != null ? [r.bookEditionId] : [],
          ),
        )
        .execute()
    ).map((e) => [e.id, e]),
  );
  const held = rows.flatMap((r) => {
    if (!r.torrentHash) return [];
    const media = r.mediaId != null ? mediaById.get(r.mediaId) : undefined;
    const edition =
      r.bookEditionId != null ? editionById.get(r.bookEditionId) : undefined;
    return [
      {
        id: r.id,
        torrentHash: r.torrentHash,
        indexer: r.indexer,
        grabbedAt: r.grabbedAt,
        mediaId: r.mediaId,
        episodeId: r.episodeId,
        bookEditionId: r.bookEditionId,
        media: media ?? null,
        book: edition
          ? {
              id: edition.bookId,
              title: edition.bookTitle,
              coverUrl: edition.bookCoverUrl,
              kind: edition.kind,
            }
          : null,
      },
    ];
  });
  const mediaIds = [
    ...new Set(held.flatMap((h) => (h.mediaId != null ? [h.mediaId] : []))),
  ];
  const editionIds = [
    ...new Set(
      held.flatMap((h) => (h.bookEditionId != null ? [h.bookEditionId] : [])),
    ),
  ];
  const completed = await db
    .selectFrom("download_history")
    .select([
      "id",
      "media_id as mediaId",
      "episode_id as episodeId",
      "book_edition_id as bookEditionId",
      "grabbed_at as grabbedAt",
    ])
    .where("completed_at", "is not", null)
    .where("failed", "=", false)
    .where((eb) =>
      eb.or([
        eb("media_id", "in", mediaIds),
        eb("book_edition_id", "in", editionIds),
      ]),
    )
    .execute();
  const torrentsView = buildSeedingTorrents(
    held,
    torrents,
    ctx,
    supersededIds(held, completed),
  );

  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  // Same single-table sort as before, so rows released at the same instant keep their order.
  const releasedRows = await db
    .selectFrom("download_history")
    .select([
      "torrent_hash as torrentHash",
      "release_title as releaseTitle",
      "seed_release_reason as seedReleaseReason",
      "seed_released_at as seedReleasedAt",
      "seed_released_bytes as seedReleasedBytes",
      "media_id as mediaId",
      "book_edition_id as bookEditionId",
    ])
    .where("seed_released_at", ">=", startOfDay)
    .where("seed_release_reason", "in", RELEASE_REASONS_SHOWN)
    .orderBy("seed_released_at", "desc")
    .execute();
  const mediaTitles = new Map(
    (
      await db
        .selectFrom("library_media")
        .select(["id", "title"])
        .where(
          "id",
          "in",
          releasedRows.flatMap((r) => (r.mediaId != null ? [r.mediaId] : [])),
        )
        .execute()
    ).map((m) => [m.id, m.title]),
  );
  const bookTitles = new Map(
    (
      await db
        .selectFrom("book_editions as be")
        .innerJoin("library_books as lb", "lb.id", "be.book_id")
        .select(["be.id", "lb.title"])
        .where(
          "be.id",
          "in",
          releasedRows.flatMap((r) =>
            r.bookEditionId != null ? [r.bookEditionId] : [],
          ),
        )
        .execute()
    ).map((b) => [b.id, b.title]),
  );
  const releasedWithTitles = releasedRows.map((r) => {
    const mediaTitle =
      r.mediaId != null ? mediaTitles.get(r.mediaId) : undefined;
    const bookTitle =
      r.bookEditionId != null ? bookTitles.get(r.bookEditionId) : undefined;
    return {
      torrentHash: r.torrentHash,
      releaseTitle: r.releaseTitle,
      seedReleaseReason: r.seedReleaseReason,
      seedReleasedAt: r.seedReleasedAt,
      seedReleasedBytes: r.seedReleasedBytes,
      media: mediaTitle === undefined ? null : { title: mediaTitle },
      bookEdition:
        bookTitle === undefined ? null : { book: { title: bookTitle } },
    };
  });
  const releasedByHash = new Map<string, ReleasedTorrent>();
  for (const r of releasedWithTitles) {
    const hash = r.torrentHash?.toLowerCase();
    if (!hash || releasedByHash.has(hash) || !r.seedReleasedAt) continue;
    releasedByHash.set(hash, {
      hash,
      title: r.media?.title ?? r.bookEdition?.book.title ?? r.releaseTitle,
      reason: r.seedReleaseReason as SeedReleaseReason,
      released_at: r.seedReleasedAt.toISOString(),
      size_bytes:
        r.seedReleasedBytes != null ? Number(r.seedReleasedBytes) : null,
    });
  }

  let wouldReleaseNow: { count: number; bytes: number } | undefined;
  if (preview) {
    const pendingHashes = await defaultSweepDeps.loadPendingHashes();
    wouldReleaseNow = previewSeedRelease(
      held.map((h) => ({
        id: h.id,
        torrentHash: h.torrentHash,
        indexer: h.indexer,
      })),
      torrents,
      { ...ctx, pendingHashes },
    );
  }

  return {
    enabled,
    torrents: torrentsView,
    released_today: [...releasedByHash.values()],
    ...(wouldReleaseNow ? { would_release_now: wouldReleaseNow } : {}),
  };
}
