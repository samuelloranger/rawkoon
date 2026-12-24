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
    db
      .selectFrom("download_history as dh")
      .leftJoin("library_media as m", "m.id", "dh.media_id")
      .leftJoin("book_editions as be", "be.id", "dh.book_edition_id")
      .leftJoin("library_books as lb", "lb.id", "be.book_id")
      .select([
        "dh.id",
        "dh.torrent_hash as torrentHash",
        "dh.indexer",
        "dh.grabbed_at as grabbedAt",
        "dh.media_id as mediaId",
        "dh.episode_id as episodeId",
        "dh.book_edition_id as bookEditionId",
        "m.id as mediaRowId",
        "m.title as mediaTitle",
        "m.year as mediaYear",
        "m.poster_url as mediaPosterUrl",
        "m.type as mediaType",
        "be.id as editionRowId",
        "be.kind as editionKind",
        "lb.id as bookId",
        "lb.title as bookTitle",
        "lb.cover_url as bookCoverUrl",
      ])
      .where("dh.completed_at", "is not", null)
      .where("dh.failed", "=", false)
      .where("dh.seed_released_at", "is", null)
      .where("dh.torrent_hash", "is not", null)
      .execute(),
  ]);
  const held = rows.flatMap((r) =>
    r.torrentHash
      ? [
          {
            id: r.id,
            torrentHash: r.torrentHash,
            indexer: r.indexer,
            grabbedAt: r.grabbedAt,
            mediaId: r.mediaId,
            episodeId: r.episodeId,
            bookEditionId: r.bookEditionId,
            media:
              r.mediaRowId == null
                ? null
                : {
                    id: r.mediaRowId,
                    title: r.mediaTitle!,
                    year: r.mediaYear,
                    posterUrl: r.mediaPosterUrl,
                    type: r.mediaType!,
                  },
            book:
              r.editionRowId == null
                ? null
                : {
                    id: r.bookId!,
                    title: r.bookTitle!,
                    coverUrl: r.bookCoverUrl,
                    kind: r.editionKind!,
                  },
          },
        ]
      : [],
  );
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
  const releasedRows = (
    await db
      .selectFrom("download_history as dh")
      .leftJoin("library_media as m", "m.id", "dh.media_id")
      .leftJoin("book_editions as be", "be.id", "dh.book_edition_id")
      .leftJoin("library_books as lb", "lb.id", "be.book_id")
      .select([
        "dh.torrent_hash as torrentHash",
        "dh.release_title as releaseTitle",
        "dh.seed_release_reason as seedReleaseReason",
        "dh.seed_released_at as seedReleasedAt",
        "dh.seed_released_bytes as seedReleasedBytes",
        "m.title as mediaTitle",
        "lb.title as bookTitle",
      ])
      .where("dh.seed_released_at", ">=", startOfDay)
      .where("dh.seed_release_reason", "in", RELEASE_REASONS_SHOWN)
      .orderBy("dh.seed_released_at", "desc")
      .execute()
  ).map((r) => ({
    torrentHash: r.torrentHash,
    releaseTitle: r.releaseTitle,
    seedReleaseReason: r.seedReleaseReason,
    seedReleasedAt: r.seedReleasedAt,
    seedReleasedBytes: r.seedReleasedBytes,
    media: r.mediaTitle == null ? null : { title: r.mediaTitle },
    bookEdition: r.bookTitle == null ? null : { book: { title: r.bookTitle } },
  }));
  const releasedByHash = new Map<string, ReleasedTorrent>();
  for (const r of releasedRows) {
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
