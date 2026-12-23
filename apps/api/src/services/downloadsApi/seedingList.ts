import { db } from "@rawkoon/api/db/client";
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
import { or } from "@prisma/orm-postgres/orm-client";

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
    db.orm.public.DownloadHistory.where({ failed: false, seedReleasedAt: null })
      .where((r) => r.completedAt.isNotNull())
      .where((r) => r.torrentHash.isNotNull())
      .select(
        "id",
        "torrentHash",
        "indexer",
        "grabbedAt",
        "mediaId",
        "episodeId",
        "bookEditionId",
      )
      .include("media", (m) =>
        m.select("id", "title", "year", "posterUrl", "type"),
      )
      .include("bookEdition", (be) =>
        be
          .select("kind")
          .include("book", (b) => b.select("id", "title", "coverUrl")),
      )
      .all(),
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
            media: r.media,
            book: r.bookEdition
              ? { ...r.bookEdition.book!, kind: r.bookEdition.kind }
              : null,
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
  const completed = await db.orm.public.DownloadHistory.where({ failed: false })
    .where((r) => r.completedAt.isNotNull())
    .where((r) => or(r.mediaId.in(mediaIds), r.bookEditionId.in(editionIds)))
    .select("id", "mediaId", "episodeId", "bookEditionId", "grabbedAt")
    .all();
  const torrentsView = buildSeedingTorrents(
    held,
    torrents,
    ctx,
    supersededIds(held, completed),
  );

  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const releasedRows = await db.orm.public.DownloadHistory.where((r) =>
    r.seedReleasedAt.gte(startOfDay),
  )
    .where((r) => r.seedReleaseReason.in(RELEASE_REASONS_SHOWN))
    .select(
      "torrentHash",
      "releaseTitle",
      "seedReleaseReason",
      "seedReleasedAt",
      "seedReleasedBytes",
    )
    .include("media", (m) => m.select("title"))
    // shortcut: bookEdition also returns its id, because a nested select cannot name zero scalars; only book.title is read.
    .include("bookEdition", (be) =>
      be.select("id").include("book", (b) => b.select("title")),
    )
    .orderBy((r) => r.seedReleasedAt.desc())
    .all();
  const releasedByHash = new Map<string, ReleasedTorrent>();
  for (const r of releasedRows) {
    const hash = r.torrentHash?.toLowerCase();
    if (!hash || releasedByHash.has(hash) || !r.seedReleasedAt) continue;
    releasedByHash.set(hash, {
      hash,
      title: r.media?.title ?? r.bookEdition?.book!.title ?? r.releaseTitle,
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
