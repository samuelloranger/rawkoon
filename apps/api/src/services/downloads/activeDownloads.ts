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

/** The ids a `where in` needs, without NULLs. */
const idsOf = (xs: Array<number | null>) =>
  xs.flatMap((x) => (x == null ? [] : [x]));

/** Grabs still in flight for movies and shows, oldest first. */
export async function loadActiveGrabRows(): Promise<ActiveGrabRow[]> {
  // One grab scan, then media and episodes by id: the order of ties on grabbed_at stays the scan's.
  const rows = await db
    .selectFrom("download_history")
    .select([
      "id",
      "release_title as releaseTitle",
      "torrent_hash as torrentHash",
      "season",
      "episode_id as episodeId",
      "media_id as mediaId",
    ])
    .where("completed_at", "is", null)
    .where("failed", "=", false)
    .where("torrent_hash", "is not", null)
    .where("media_id", "is not", null)
    .orderBy("grabbed_at", "asc")
    .execute();
  const media = new Map(
    (
      await db
        .selectFrom("library_media")
        .select(["id", "title", "type", "poster_url as posterUrl"])
        .where("id", "in", idsOf(rows.map((r) => r.mediaId)))
        .execute()
    ).map((m) => [m.id, m]),
  );
  const episodes = new Map(
    (
      await db
        .selectFrom("library_episodes")
        .select(["id", "season", "episode"])
        .where("id", "in", idsOf(rows.map((r) => r.episodeId)))
        .execute()
    ).map((e) => [e.id, e]),
  );
  return rows.map((r) => {
    const m = r.mediaId != null ? media.get(r.mediaId) : undefined;
    const e = r.episodeId != null ? episodes.get(r.episodeId) : undefined;
    return {
      id: r.id,
      releaseTitle: r.releaseTitle,
      torrentHash: r.torrentHash,
      season: r.season,
      episodeId: r.episodeId,
      media: m
        ? { id: m.id, title: m.title, type: m.type, posterUrl: m.posterUrl }
        : null,
      episode: e ? { season: e.season, episode: e.episode } : null,
    };
  });
}

export interface ActiveBookGrabRow {
  id: number;
  torrentHash: string | null;
  bookEdition: { book: { id: number; title: string } } | null;
}

/** Book grabs still in flight, oldest first. */
export async function loadActiveBookGrabRows(): Promise<ActiveBookGrabRow[]> {
  const rows = await db
    .selectFrom("download_history")
    .select([
      "id",
      "torrent_hash as torrentHash",
      "book_edition_id as bookEditionId",
    ])
    .where("completed_at", "is", null)
    .where("failed", "=", false)
    .where("torrent_hash", "is not", null)
    .where("book_edition_id", "is not", null)
    .orderBy("grabbed_at", "asc")
    .execute();
  const editions = new Map(
    (
      await db
        .selectFrom("book_editions as be")
        .innerJoin("library_books as lb", "lb.id", "be.book_id")
        .select(["be.id as id", "lb.id as bookId", "lb.title as bookTitle"])
        .where("be.id", "in", idsOf(rows.map((r) => r.bookEditionId)))
        .execute()
    ).map((e) => [e.id, e]),
  );
  return rows.map((r) => {
    const e =
      r.bookEditionId != null ? editions.get(r.bookEditionId) : undefined;
    return {
      id: r.id,
      torrentHash: r.torrentHash,
      bookEdition: e ? { book: { id: e.bookId, title: e.bookTitle } } : null,
    };
  });
}
