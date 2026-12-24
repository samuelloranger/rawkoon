import { db } from "@rawkoon/api/db/kysely";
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
  const rows = await db
    .selectFrom("download_history as dh")
    .leftJoin("library_media as m", "m.id", "dh.media_id")
    .leftJoin("library_episodes as e", "e.id", "dh.episode_id")
    .select([
      "dh.id",
      "dh.release_title as releaseTitle",
      "dh.torrent_hash as torrentHash",
      "dh.season",
      "dh.episode_id as episodeId",
      "m.id as mediaId",
      "m.title as mediaTitle",
      "m.type as mediaType",
      "m.poster_url as mediaPosterUrl",
      "e.id as episodeRowId",
      "e.season as episodeSeason",
      "e.episode as episodeNumber",
    ])
    .where("dh.completed_at", "is", null)
    .where("dh.failed", "=", false)
    .where("dh.torrent_hash", "is not", null)
    .where("dh.media_id", "is not", null)
    .orderBy("dh.grabbed_at", "asc")
    .execute();
  return rows.map((r) => ({
    id: r.id,
    releaseTitle: r.releaseTitle,
    torrentHash: r.torrentHash,
    season: r.season,
    episodeId: r.episodeId,
    media:
      r.mediaId == null
        ? null
        : {
            id: r.mediaId,
            title: r.mediaTitle!,
            type: r.mediaType!,
            posterUrl: r.mediaPosterUrl,
          },
    episode:
      r.episodeRowId == null
        ? null
        : { season: r.episodeSeason!, episode: r.episodeNumber! },
  }));
}

export interface ActiveBookGrabRow {
  id: number;
  torrentHash: string | null;
  bookEdition: { book: { id: number; title: string } } | null;
}

/** Book grabs still in flight, oldest first. */
export async function loadActiveBookGrabRows(): Promise<ActiveBookGrabRow[]> {
  const rows = await db
    .selectFrom("download_history as dh")
    .leftJoin("book_editions as be", "be.id", "dh.book_edition_id")
    .leftJoin("library_books as lb", "lb.id", "be.book_id")
    .select([
      "dh.id",
      "dh.torrent_hash as torrentHash",
      "be.id as editionRowId",
      "lb.id as bookId",
      "lb.title as bookTitle",
    ])
    .where("dh.completed_at", "is", null)
    .where("dh.failed", "=", false)
    .where("dh.torrent_hash", "is not", null)
    .where("dh.book_edition_id", "is not", null)
    .orderBy("dh.grabbed_at", "asc")
    .execute();
  return rows.map((r) => ({
    id: r.id,
    torrentHash: r.torrentHash,
    bookEdition:
      r.editionRowId == null
        ? null
        : { book: { id: r.bookId!, title: r.bookTitle! } },
  }));
}
