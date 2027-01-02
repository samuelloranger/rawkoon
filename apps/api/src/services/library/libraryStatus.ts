import type { Selectable } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import type {
  BookEditions,
  LibraryEpisodes,
  LibraryMedia,
} from "@rawkoon/api/db/types";
import {
  reopenedStatus,
  targetHasFileOnDisk,
} from "@rawkoon/api/services/library/targetHasFileOnDisk";
import {
  emitBookUpdate,
  emitLibraryUpdate,
} from "@rawkoon/api/services/libraryEvents";
import type {
  BookEditionStatus,
  LibraryMediaStatus,
} from "@rawkoon/shared/types";

export type MediaRow = Selectable<LibraryMedia>;
export type EpisodeRow = Selectable<LibraryEpisodes>;
export type BookEditionRow = Selectable<BookEditions>;

/** Shared guard: never clobber an in-flight grab ("downloading" or "upgrading"). */
export const IN_FLIGHT = ["downloading", "upgrading"] as const;

function emitMedia(mediaId: number): void {
  emitLibraryUpdate(mediaId);
}

function emitBook(bookId: number): void {
  emitBookUpdate(bookId);
}

/**
 * Grabbed: wanted -> downloading (or downloaded -> upgrading).
 */
export async function setGrabbed(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
  isUpgrade?: boolean;
  /** Adopted grabs reset the attempt counter instead of bumping it. */
  resetSearchAttempts?: boolean;
}): Promise<{ bookId: number } | undefined> {
  if (opts.episodeId != null) {
    const episodeId = opts.episodeId;
    const query = db
      .updateTable("libraryEpisodes")
      .set({
        status: opts.isUpgrade ? "upgrading" : "downloading",
        searchAttempts: 0,
      })
      .where("id", "=", episodeId);
    await (opts.mediaId != null
      ? query.where("mediaId", "=", opts.mediaId)
      : query
    ).executeTakeFirstOrThrow();
    if (opts.mediaId != null) emitMedia(opts.mediaId);
    return undefined;
  }
  if (opts.mediaId != null) {
    await touch(db, "libraryMedia")
      .set({
        status: opts.isUpgrade ? "upgrading" : "downloading",
        searchAttempts: 0,
      })
      .where("id", "=", opts.mediaId)
      .executeTakeFirstOrThrow();
    emitMedia(opts.mediaId);
    return undefined;
  }
  if (opts.bookEditionId != null) {
    const status = opts.isUpgrade ? "upgrading" : "downloading";
    const query = touch(db, "bookEditions");
    const row = await (opts.resetSearchAttempts
      ? query
          .set({ status, searchAttempts: 0 })
          .where("id", "=", opts.bookEditionId)
      : query
          .set({
            status,
            searchAttempts: (eb) => eb("searchAttempts", "+", 1),
          })
          .where("id", "=", opts.bookEditionId)
    )
      .returningAll()
      .executeTakeFirstOrThrow();
    emitBook(row.bookId);
    return { bookId: row.bookId };
  }
  return undefined;
}

/**
 * Completed: downloading -> downloaded (or upgrading -> downloaded).
 * Called when a download finishes.
 */
export async function setCompleted(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
}): Promise<void> {
  if (opts.episodeId != null) {
    const episodeId = opts.episodeId;
    const query = db
      .updateTable("libraryEpisodes")
      .set({
        status: "downloaded",
        downloadedAt: new Date(),
        searchAttempts: 0,
      })
      .where("id", "=", episodeId);
    const result = await (opts.mediaId != null
      ? query.where("mediaId", "=", opts.mediaId)
      : query
    )
      .returning("id")
      .execute();
    if (result.length > 0 && opts.mediaId != null) emitMedia(opts.mediaId);
  } else if (opts.mediaId != null) {
    const result = await touch(db, "libraryMedia")
      .set({ status: "downloaded", searchAttempts: 0 })
      .where("id", "=", opts.mediaId)
      .returning("id")
      .execute();
    if (result.length > 0) emitMedia(opts.mediaId);
  } else if (opts.bookEditionId != null) {
    const result = await touch(db, "bookEditions")
      .set({ status: "downloaded" })
      .where("id", "=", opts.bookEditionId)
      .returningAll()
      .execute();
    for (const row of result) emitBook(row.bookId);
  }
}

/**
 * Rejected: downloaded -> wanted when import is rejected.
 */
export async function setRejected(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
  isUpgrade?: boolean;
}): Promise<void> {
  if (opts.isUpgrade) return;

  if (opts.episodeId != null) {
    const episodeId = opts.episodeId;
    const query = db
      .updateTable("libraryEpisodes")
      .set({ status: "wanted" })
      .where("id", "=", episodeId)
      .where("status", "=", "downloaded");
    const result = await (opts.mediaId != null
      ? query.where("mediaId", "=", opts.mediaId)
      : query
    )
      .returning("id")
      .execute();
    if (result.length > 0 && opts.mediaId != null) emitMedia(opts.mediaId);
  } else if (opts.mediaId != null) {
    const result = await touch(db, "libraryMedia")
      .set({ status: "wanted" })
      .where("id", "=", opts.mediaId)
      .where("status", "=", "downloaded")
      .returning("id")
      .execute();
    if (result.length > 0) emitMedia(opts.mediaId);
  } else if (opts.bookEditionId != null) {
    const result = await touch(db, "bookEditions")
      .set({ status: "wanted" })
      .where("id", "=", opts.bookEditionId)
      .where("status", "=", "downloaded")
      .returningAll()
      .execute();
    for (const row of result) emitBook(row.bookId);
  }
}

/**
 * Failed: downloading -> reopenedStatus (wanted or downloaded) or upgrading -> downloaded.
 * Only unblocks when no other active grab exists for the target.
 */
export async function setFailed(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
  /** Current download row to exclude from the pending-grab check. */
  downloadHistoryId?: number;
}): Promise<boolean> {
  if (opts.episodeId != null) {
    const episodeId = opts.episodeId;
    const mediaId = opts.mediaId ?? null;
    const pending = db
      .selectFrom("downloadHistory")
      .select((eb) => eb.fn.countAll().as("count"))
      .where("episodeId", "=", episodeId)
      .where("failed", "=", false)
      .where("completedAt", "is", null);
    const { count } = await (opts.downloadHistoryId != null
      ? pending.where("id", "!=", opts.downloadHistoryId)
      : pending
    ).executeTakeFirstOrThrow();
    if (Number(count) > 0) return false;

    const next = await reopenedStatus({ mediaId, episodeId });
    const [reopened, reverted] = await Promise.all([
      db
        .updateTable("libraryEpisodes")
        .set({ status: next })
        .where("id", "=", episodeId)
        .where("status", "=", "downloading")
        .returning("id")
        .execute(),
      db
        .updateTable("libraryEpisodes")
        .set({ status: "downloaded" })
        .where("id", "=", episodeId)
        .where("status", "=", "upgrading")
        .returning("id")
        .execute(),
    ]);
    if (reopened.length + reverted.length > 0 && mediaId != null) {
      emitMedia(mediaId);
    }
    return reopened.length + reverted.length > 0;
  } else if (opts.mediaId != null) {
    const mediaId = opts.mediaId;
    const pending = db
      .selectFrom("downloadHistory")
      .select((eb) => eb.fn.countAll().as("count"))
      .where("mediaId", "=", mediaId)
      .where("episodeId", "is", null)
      .where("failed", "=", false)
      .where("completedAt", "is", null);
    const { count } = await (opts.downloadHistoryId != null
      ? pending.where("id", "!=", opts.downloadHistoryId)
      : pending
    ).executeTakeFirstOrThrow();
    if (Number(count) > 0) return false;

    const next = await reopenedStatus({ mediaId, episodeId: null });
    const reopened = await touch(db, "libraryMedia")
      .set({ status: next })
      .where("id", "=", mediaId)
      .where("status", "=", "downloading")
      .returning("id")
      .execute();
    const reverted = await touch(db, "libraryMedia")
      .set({ status: "downloaded" })
      .where("id", "=", mediaId)
      .where("status", "=", "upgrading")
      .returning("id")
      .execute();
    if (reopened.length + reverted.length > 0) emitMedia(mediaId);
    return reopened.length + reverted.length > 0;
  } else if (opts.bookEditionId != null) {
    const pending = db
      .selectFrom("downloadHistory")
      .select((eb) => eb.fn.countAll().as("count"))
      .where("bookEditionId", "=", opts.bookEditionId)
      .where("failed", "=", false)
      .where("completedAt", "is", null);
    const { count } = await (opts.downloadHistoryId != null
      ? pending.where("id", "!=", opts.downloadHistoryId)
      : pending
    ).executeTakeFirstOrThrow();
    if (Number(count) > 0) return false;

    const row = await db
      .selectFrom("bookEditions")
      .select("bookId")
      .where("id", "=", opts.bookEditionId)
      .executeTakeFirst();
    if (!row) return false;
    const reopened = await touch(db, "bookEditions")
      .set({ status: "wanted" })
      .where("id", "=", opts.bookEditionId)
      .where("status", "=", "downloading")
      .returning("id")
      .execute();
    const reverted = await touch(db, "bookEditions")
      .set({ status: "downloaded" })
      .where("id", "=", opts.bookEditionId)
      .where("status", "=", "upgrading")
      .returning("id")
      .execute();
    const changed = reopened.length + reverted.length > 0;
    if (changed) emitBook(row.bookId);
    return changed;
  }
  return false;
}

/** Clear a stale "downloading" movie status after its active rows were removed. */
export async function clearStaleDownloading(mediaId: number): Promise<void> {
  const result = await touch(db, "libraryMedia")
    .set({ status: await reopenedStatus({ mediaId, episodeId: null }) })
    .where("id", "=", mediaId)
    .where("status", "=", "downloading")
    .returning("id")
    .execute();
  if (result.length > 0) emitMedia(mediaId);
}

/** Manual media status override; wanted resolves via reopenedStatus. */
export async function setManualMediaStatus(
  mediaId: number,
  status: LibraryMediaStatus,
  opts: { resolveWanted?: boolean; resetSearchAttempts?: boolean } = {},
): Promise<MediaRow> {
  const resolveWanted = opts.resolveWanted ?? true;
  const resetSearchAttempts = opts.resetSearchAttempts ?? status === "wanted";
  const next =
    status === "wanted" && resolveWanted
      ? await reopenedStatus({ mediaId, episodeId: null })
      : status;
  const row = await touch(db, "libraryMedia")
    .set({
      status: next,
      ...(resetSearchAttempts ? { searchAttempts: 0 } : {}),
    })
    .where("id", "=", mediaId)
    .returningAll()
    .executeTakeFirstOrThrow();
  emitMedia(mediaId);
  return row;
}

/** Manual episode status override; wanted resolves via reopenedStatus. */
export async function setManualEpisodeStatus(
  mediaId: number,
  episodeId: number,
  status: LibraryMediaStatus,
  opts: { resolveWanted?: boolean; resetSearchAttempts?: boolean } = {},
): Promise<EpisodeRow> {
  const resolveWanted = opts.resolveWanted ?? true;
  const resetSearchAttempts = opts.resetSearchAttempts ?? status === "wanted";
  const next =
    status === "wanted" && resolveWanted
      ? await reopenedStatus({ mediaId, episodeId })
      : status;
  const row = await db
    .updateTable("libraryEpisodes")
    .set({
      status: next,
      ...(resetSearchAttempts ? { searchAttempts: 0 } : {}),
    })
    .where("id", "=", episodeId)
    .where("mediaId", "=", mediaId)
    .returningAll()
    .executeTakeFirstOrThrow();
  emitMedia(mediaId);
  return row;
}

/** TMDB refresh: persist airing status and heal a stale grab latch in one update. */
export async function setMediaTmdbStatus(opts: {
  mediaId: number;
  tmdbStatus: string | null;
  status?: LibraryMediaStatus | null;
}): Promise<void> {
  await touch(db, "libraryMedia")
    .set({
      tmdbStatus: opts.tmdbStatus,
      ...(opts.status ? { status: opts.status } : {}),
    })
    .where("id", "=", opts.mediaId)
    .returning("id")
    .executeTakeFirstOrThrow();
  if (opts.status) emitMedia(opts.mediaId);
}

/** Manual book-edition status override. */
export async function setManualBookStatus(
  bookEditionId: number,
  status: BookEditionStatus,
): Promise<BookEditionRow> {
  const row = await touch(db, "bookEditions")
    .set({ status })
    .where("id", "=", bookEditionId)
    .returningAll()
    .executeTakeFirstOrThrow();
  emitBook(row.bookId);
  return row;
}

/** Manual override (admin) by target shape. */
export async function setManualStatus(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
  status: LibraryMediaStatus;
}): Promise<void> {
  if (opts.episodeId != null && opts.mediaId != null) {
    await setManualEpisodeStatus(opts.mediaId, opts.episodeId, opts.status);
  } else if (opts.mediaId != null) {
    await setManualMediaStatus(opts.mediaId, opts.status);
  } else if (opts.bookEditionId != null) {
    await setManualBookStatus(opts.bookEditionId, opts.status);
  }
}

/** Record a search miss: bump searchAttempts (and lastMissAt), skipping at the cap. */
export async function recordSearchMiss(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
  searchAttempts: number;
  lastMissAt?: Date;
  reachedCap: boolean;
}): Promise<void> {
  const patch = {
    searchAttempts: opts.searchAttempts,
    ...(opts.lastMissAt !== undefined ? { lastMissAt: opts.lastMissAt } : {}),
    ...(opts.reachedCap ? { status: "skipped" as const } : {}),
  };
  if (opts.bookEditionId != null) {
    const row = await touch(db, "bookEditions")
      .set(patch)
      .where("id", "=", opts.bookEditionId)
      .returningAll()
      .executeTakeFirstOrThrow();
    if (opts.reachedCap) emitBook(row.bookId);
    return;
  }
  if ("episodeId" in opts) {
    const episodeId = opts.episodeId as number;
    await db
      .updateTable("libraryEpisodes")
      .set(patch)
      .where("id", "=", episodeId)
      .returning("id")
      .executeTakeFirstOrThrow();
    if (opts.reachedCap && opts.mediaId != null) emitMedia(opts.mediaId);
    return;
  }
  if (opts.mediaId != null) {
    await touch(db, "libraryMedia")
      .set(patch)
      .where("id", "=", opts.mediaId)
      .returning("id")
      .executeTakeFirstOrThrow();
    if (opts.reachedCap) emitMedia(opts.mediaId);
  }
}

/**
 * Skip at cap: searchAttempts reached MAX -> status = skipped.
 */
export async function setSkipped(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
}): Promise<void> {
  if (opts.episodeId != null && opts.mediaId != null) {
    const result = await db
      .updateTable("libraryEpisodes")
      .set({ status: "skipped" })
      .where("id", "=", opts.episodeId)
      .where("mediaId", "=", opts.mediaId)
      .where("status", "not in", IN_FLIGHT)
      .returning("id")
      .execute();
    if (result.length > 0) emitMedia(opts.mediaId);
  } else if (opts.mediaId != null) {
    const result = await touch(db, "libraryMedia")
      .set({ status: "skipped" })
      .where("id", "=", opts.mediaId)
      .where("status", "not in", IN_FLIGHT)
      .returning("id")
      .execute();
    if (result.length > 0) emitMedia(opts.mediaId);
  } else if (opts.bookEditionId != null) {
    const result = await touch(db, "bookEditions")
      .set({ status: "skipped" })
      .where("id", "=", opts.bookEditionId)
      .where("status", "not in", IN_FLIGHT)
      .returningAll()
      .execute();
    for (const row of result) emitBook(row.bookId);
  }
}

/** Mark a media item downloaded after a file was placed/scanned. */
export async function markMediaDownloaded(opts: {
  mediaId: number;
  from?: LibraryMediaStatus[];
}): Promise<boolean> {
  const query = touch(db, "libraryMedia")
    .set({ status: "downloaded" })
    .where("id", "=", opts.mediaId);
  const result = await (opts.from
    ? query.where("status", "in", opts.from)
    : query
  )
    .returning("id")
    .execute();
  if (result.length === 0) return false;
  emitMedia(opts.mediaId);
  return true;
}

/** Mark an episode downloaded after a file was placed/scanned. */
export async function markEpisodeDownloaded(opts: {
  mediaId: number;
  episodeId: number;
  downloadedAt?: Date | null;
  from?: LibraryMediaStatus[];
  onlyIfNotDownloaded?: boolean;
}): Promise<boolean> {
  const query = db
    .updateTable("libraryEpisodes")
    .set({
      status: "downloaded",
      ...(opts.downloadedAt !== undefined
        ? { downloadedAt: opts.downloadedAt }
        : {}),
    })
    .where("id", "=", opts.episodeId);
  let scoped = query;
  if (opts.onlyIfNotDownloaded) {
    scoped = scoped.where("status", "<>", "downloaded");
  }
  if (opts.from) {
    scoped = scoped.where("status", "in", opts.from);
  }
  const result = await scoped.returning("id").execute();
  if (result.length === 0) return false;
  emitMedia(opts.mediaId);
  return true;
}

/** Mark several episodes downloaded (season pack import). */
export async function markEpisodesDownloaded(opts: {
  mediaId: number;
  episodeIds: number[];
}): Promise<number> {
  const result = await db
    .updateTable("libraryEpisodes")
    .set({ status: "downloaded" })
    .where("id", "in", opts.episodeIds)
    .where("status", "<>", "downloaded")
    .returning("id")
    .execute();
  if (result.length > 0) emitMedia(opts.mediaId);
  return result.length;
}

/** Mark a book edition downloaded after its files are in place. */
export async function markBookDownloaded(opts: {
  bookEditionId: number;
  narrators?: string[];
}): Promise<BookEditionRow> {
  const row = await touch(db, "bookEditions")
    .set({
      status: "downloaded",
      ...(opts.narrators && opts.narrators.length > 0
        ? { narrators: opts.narrators }
        : {}),
    })
    .where("id", "=", opts.bookEditionId)
    .returningAll()
    .executeTakeFirstOrThrow();
  emitBook(row.bookId);
  return row;
}

/** Put a book edition back to wanted (rescan removed its only files). */
export async function resetBookToWanted(opts: {
  bookEditionId: number;
}): Promise<void> {
  const row = await touch(db, "bookEditions")
    .set({ status: "wanted" })
    .where("id", "=", opts.bookEditionId)
    .returningAll()
    .executeTakeFirstOrThrow();
  emitBook(row.bookId);
}

/** Manual-search reset for a movie: searchAttempts 0, then reopen unless in flight. */
export async function reopenMediaForManualSearch(
  id: number,
): Promise<{ count: number }> {
  await touch(db, "libraryMedia")
    .set({ searchAttempts: 0 })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  const result = await touch(db, "libraryMedia")
    .set({ status: await reopenedStatus({ mediaId: id, episodeId: null }) })
    .where("id", "=", id)
    .where("status", "not in", IN_FLIGHT)
    .executeTakeFirstOrThrow();
  const count = Number(result.numUpdatedRows);
  if (count > 0) emitMedia(id);
  return { count };
}

/** Manual-search reset for an episode: searchAttempts 0, then reopen unless in flight. */
export async function reopenEpisodeForManualSearch(
  mediaId: number,
  episodeId: number,
): Promise<{ count: number }> {
  await db
    .updateTable("libraryEpisodes")
    .set({ searchAttempts: 0 })
    .where("id", "=", episodeId)
    .returning("id")
    .executeTakeFirstOrThrow();
  const result = await db
    .updateTable("libraryEpisodes")
    .set({ status: await reopenedStatus({ mediaId, episodeId }) })
    .where("id", "=", episodeId)
    .where("status", "not in", IN_FLIGHT)
    .executeTakeFirstOrThrow();
  const count = Number(result.numUpdatedRows);
  if (count > 0) emitMedia(mediaId);
  return { count };
}

/** Retry skipped episodes of a season: with files -> downloaded, without -> wanted. */
export async function retrySkippedEpisodes(
  mediaId: number,
  season: number,
): Promise<number> {
  const skipped = (hasFile: boolean) =>
    db
      .updateTable("libraryEpisodes")
      .where("mediaId", "=", mediaId)
      .where("season", "=", season)
      .where("status", "=", "skipped")
      .where((eb) => {
        const file = eb
          .selectFrom("mediaFiles as f")
          .select("f.id")
          .whereRef("f.episodeId", "=", "libraryEpisodes.id");
        return hasFile ? eb.exists(file) : eb.not(eb.exists(file));
      });
  const [missing, kept] = await Promise.all([
    skipped(false)
      .set({ status: "wanted", searchAttempts: 0 })
      .executeTakeFirstOrThrow(),
    skipped(true)
      .set({ status: "downloaded", searchAttempts: 0 })
      .executeTakeFirstOrThrow(),
  ]);
  const total = Number(missing.numUpdatedRows) + Number(kept.numUpdatedRows);
  if (total > 0) emitMedia(mediaId);
  return total;
}

/** Mark a movie (downloaded -> upgrading) for an upgrade search; true when marked. */
export async function beginMediaUpgrade(mediaId: number): Promise<boolean> {
  const marked = await touch(db, "libraryMedia")
    .set({ status: "upgrading" })
    .where("id", "=", mediaId)
    .where("status", "=", "downloaded")
    .returning("id")
    .executeTakeFirst();
  if (!marked) return false;
  emitMedia(mediaId);
  return true;
}

/** Mark episodes (downloaded -> upgrading) for upgrade searches. */
export async function beginEpisodeUpgrades(
  mediaId: number,
  episodeIds: number[],
): Promise<number> {
  if (episodeIds.length === 0) return 0;
  const result = await db
    .updateTable("libraryEpisodes")
    .set({ status: "upgrading" })
    .where("id", "in", episodeIds)
    .where("mediaId", "=", mediaId)
    .where("status", "=", "downloaded")
    .returning("id")
    .execute();
  if (result.length > 0) emitMedia(mediaId);
  return result.length;
}

/** Reset a movie to wanted when its last file was deleted. */
export async function resetMediaAfterFileRemoval(
  mediaId: number,
): Promise<boolean> {
  const result = await touch(db, "libraryMedia")
    .set({ status: "wanted", searchAttempts: 0 })
    .where("id", "=", mediaId)
    .where("status", "not in", ["wanted", "skipped"])
    .returning("id")
    .execute();
  if (result.length === 0) return false;
  emitMedia(mediaId);
  return true;
}

/** Reset an episode to wanted after its files were deleted. */
export async function resetEpisodeAfterFileRemoval(
  mediaId: number,
  episodeId: number,
): Promise<void> {
  const result = await db
    .updateTable("libraryEpisodes")
    .set({ status: "wanted", searchAttempts: 0, downloadedAt: null })
    .where("id", "=", episodeId)
    .returning("id")
    .execute();
  if (result.length > 0) emitMedia(mediaId);
}

/** Rescan: reset show episodes that have no files and are not wanted/skipped. */
export async function resetEpisodesMissingFiles(
  mediaId: number,
): Promise<number> {
  const result = await db
    .updateTable("libraryEpisodes")
    .set({ status: "wanted", searchAttempts: 0, downloadedAt: null })
    .where("mediaId", "=", mediaId)
    .where("status", "not in", ["wanted", "skipped"])
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("mediaFiles as f")
            .select("f.id")
            .whereRef("f.episodeId", "=", "libraryEpisodes.id"),
        ),
      ),
    )
    .returning("id")
    .execute();
  if (result.length > 0) emitMedia(mediaId);
  return result.length;
}

/** Rescan: reset a media item to wanted when it has no files left. */
export async function resetMediaMissingFiles(
  mediaId: number,
): Promise<boolean> {
  const result = await touch(db, "libraryMedia")
    .set({ status: "wanted", searchAttempts: 0 })
    .where("id", "=", mediaId)
    .where("status", "not in", ["wanted", "skipped"])
    .returning("id")
    .execute();
  if (result.length === 0) return false;
  emitMedia(mediaId);
  return true;
}

/**
 * Heal wanted with files: wanted -> downloaded for rows whose file is on disk.
 */
export async function healWantedWithFiles(): Promise<number> {
  const BATCH = 200;
  const [movies, episodes] = await Promise.all([
    db
      .selectFrom("libraryMedia as m")
      .select("m.id")
      .where("m.status", "=", "wanted")
      .where("m.type", "=", "movie")
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("mediaFiles as f")
            .select("f.id")
            .whereRef("f.mediaId", "=", "m.id"),
        ),
      )
      .limit(BATCH)
      .execute(),
    db
      .selectFrom("libraryEpisodes as e")
      .select(["e.id", "e.mediaId"])
      .where("e.status", "=", "wanted")
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("mediaFiles as f")
            .select("f.id")
            .whereRef("f.episodeId", "=", "e.id"),
        ),
      )
      .limit(BATCH)
      .execute(),
  ]);
  const onDisk = async <T>(
    rows: T[],
    target: (row: T) => { mediaId: number; episodeId: number | null },
  ) => {
    const flags = await Promise.all(
      rows.map((row) => targetHasFileOnDisk(target(row))),
    );
    return rows.filter((_, i) => flags[i]);
  };
  const [movieHits, episodeHits] = await Promise.all([
    onDisk(movies, (m) => ({ mediaId: m.id, episodeId: null })),
    onDisk(episodes, (e) => ({ mediaId: e.mediaId, episodeId: e.id })),
  ]);
  const [m, e] = await Promise.all([
    touch(db, "libraryMedia")
      .set({ status: "downloaded" })
      .where(
        "id",
        "in",
        movieHits.map((r) => r.id),
      )
      .where("status", "=", "wanted")
      .executeTakeFirstOrThrow(),
    db
      .updateTable("libraryEpisodes")
      .set({ status: "downloaded" })
      .where(
        "id",
        "in",
        episodeHits.map((r) => r.id),
      )
      .where("status", "=", "wanted")
      .executeTakeFirstOrThrow(),
  ]);
  for (const hit of movieHits) emitMedia(hit.id);
  for (const hit of episodeHits) emitMedia(hit.mediaId);
  return Number(m.numUpdatedRows) + Number(e.numUpdatedRows);
}

/**
 * End upgrade if idle: upgrading -> downloaded when no in-flight download.
 */
export async function endUpgradeIfIdle(opts: {
  mediaId: number;
  episodeId?: number | null;
}): Promise<void> {
  if (opts.episodeId != null) {
    const epId = opts.episodeId;
    const result = await db
      .updateTable("libraryEpisodes")
      .set({ status: "downloaded" })
      .where("id", "=", epId)
      .where("status", "=", "upgrading")
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("downloadHistory as d")
              .select("d.id")
              .where("d.episodeId", "=", epId)
              .where("d.failed", "=", false)
              .where("d.completedAt", "is", null),
          ),
        ),
      )
      .returning("id")
      .execute();
    if (result.length > 0) emitMedia(opts.mediaId);
  } else {
    const mId = opts.mediaId;
    const result = await touch(db, "libraryMedia")
      .set({ status: "downloaded" })
      .where("id", "=", mId)
      .where("status", "=", "upgrading")
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("downloadHistory as d")
              .select("d.id")
              .where("d.mediaId", "=", mId)
              .where("d.episodeId", "is", null)
              .where("d.failed", "=", false)
              .where("d.completedAt", "is", null),
          ),
        ),
      )
      .returning("id")
      .execute();
    if (result.length > 0) emitMedia(mId);
  }
}
