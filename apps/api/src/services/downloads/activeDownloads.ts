import { db } from "@rawkoon/api/db/client";
import { estimateEtaSeconds } from "@rawkoon/api/services/downloadClient/eta";
import type { NormalizedTorrent } from "@rawkoon/api/services/downloadClient/types";
import type {
  ActiveDownloadItem,
  DownloadProgressSummaryItem,
} from "@rawkoon/shared/types";

export interface ActiveGrabRow {
  id: number;
  releaseTitle: string;
  torrentHash: string | null;
  season: number | null;
  episodeId: number | null;
  media: {
    id: number;
    title: string;
    type: string;
    posterUrl: string | null;
  } | null;
  episode: { season: number; episode: number } | null;
}

/**
 * Join in-flight grabs to their torrents by hash. A grab whose torrent the
 * client doesn't report is left out: there are no live numbers to show for it.
 */
export function buildActiveDownloads(
  rows: ActiveGrabRow[],
  torrents: NormalizedTorrent[],
): ActiveDownloadItem[] {
  const byHash = new Map(torrents.map((t) => [t.hash.toLowerCase(), t]));
  const items: ActiveDownloadItem[] = [];
  for (const row of rows) {
    if (!row.media || !row.torrentHash) continue;
    const torrent = byHash.get(row.torrentHash.toLowerCase());
    if (!torrent) continue;
    items.push({
      id: row.id,
      media_id: row.media.id,
      media_title: row.media.title,
      media_type: row.media.type === "movie" ? "movie" : "show",
      poster_url: row.media.posterUrl,
      season: row.episode?.season ?? row.season,
      episode: row.episode?.episode ?? null,
      release_title: row.releaseTitle,
      progress: torrent.progress,
      state: torrent.state,
      download_speed: Math.max(0, torrent.dlSpeed),
      eta_seconds: estimateEtaSeconds(torrent),
    });
  }
  return items;
}

/** The user-safe slice of the same join: progress per grab, no names. */
export function buildProgressSummary(
  rows: ActiveGrabRow[],
  torrents: NormalizedTorrent[],
): DownloadProgressSummaryItem[] {
  const byHash = new Map(torrents.map((t) => [t.hash.toLowerCase(), t]));
  const items: DownloadProgressSummaryItem[] = [];
  for (const row of rows) {
    if (!row.media || !row.torrentHash) continue;
    const torrent = byHash.get(row.torrentHash.toLowerCase());
    if (!torrent) continue;
    items.push({
      id: row.id,
      media_id: row.media.id,
      episode_id: row.episodeId,
      progress: torrent.progress,
    });
  }
  return items;
}

/** Grabs still in flight for movies and shows, oldest first. */
export async function loadActiveGrabRows(): Promise<ActiveGrabRow[]> {
  return await db.orm.public.DownloadHistory.where({
    completedAt: null,
    failed: false,
  })
    .where((r) => r.torrentHash.isNotNull())
    .where((r) => r.mediaId.isNotNull())
    .orderBy((r) => r.grabbedAt.asc())
    .select("id", "releaseTitle", "torrentHash", "season", "episodeId")
    .include("media", (m) => m.select("id", "title", "type", "posterUrl"))
    .include("episode", (e) => e.select("season", "episode"))
    .all();
}

export interface ActiveBookGrabRow {
  id: number;
  torrentHash: string | null;
  // Prisma 8 reads the included book as nullable, though bookId is required.
  bookEdition: { book: { id: number; title: string } | null } | null;
}

/** Book grabs still in flight, oldest first. */
export async function loadActiveBookGrabRows(): Promise<ActiveBookGrabRow[]> {
  // shortcut: bookEdition also returns its id, because a nested select cannot name zero scalars; the only reader takes book, so drop it if the row shape matters.
  return await db.orm.public.DownloadHistory.where({
    completedAt: null,
    failed: false,
  })
    .where((r) => r.torrentHash.isNotNull())
    .where((r) => r.bookEditionId.isNotNull())
    .orderBy((r) => r.grabbedAt.asc())
    .select("id", "torrentHash")
    .include("bookEdition", (be) =>
      be.select("id").include("book", (b) => b.select("id", "title")),
    )
    .all();
}
