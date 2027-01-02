import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import type { LibraryMediaStatus } from "@rawkoon/shared/types";
import {
  reopenedStatus,
  targetHasFileOnDisk,
} from "@rawkoon/api/services/library/targetHasFileOnDisk";
import { emitLibraryUpdate, emitBookUpdate } from "@rawkoon/api/services/libraryEvents";

/** Shared guard: never clobber an in-flight grab ("downloading" or "upgrading"). */
const IN_FLIGHT = ["downloading", "upgrading"] as const;

export type MediaRef = { mediaId: number; episodeId?: number | null };
export type BookRef = { bookEditionId: number; bookId: number };

async function emitMedia(mediaId: number): Promise<void> {
  emitLibraryUpdate(mediaId);
}

async function emitBook(bookId: number): Promise<void> {
  emitBookUpdate(bookId);
}

/**
 * Grabbed: wanted -> downloading (or downloaded -> upgrading).
 * Called when a new download is handed to the client.
 * Guards status so an in-flight grab is never clobbered.
 */
export async function setGrabbed(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
  bookId?: number;
  isUpgrade?: boolean;
}): Promise<void> {
  if (opts.episodeId != null && opts.mediaId != null) {
    await db
      .updateTable("libraryEpisodes")
      .set({
        status: opts.isUpgrade ? "upgrading" : "downloading",
        searchAttempts: 0,
      })
      .where("id", "=", opts.episodeId)
      .where("mediaId", "=", opts.mediaId)
      .where("status", "not in", IN_FLIGHT)
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  } else if (opts.mediaId != null) {
    await touch(db, "libraryMedia")
      .set({
        status: opts.isUpgrade ? "upgrading" : "downloading",
        searchAttempts: 0,
      })
      .where("id", "=", opts.mediaId)
      .where("status", "not in", IN_FLIGHT)
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  } else if (opts.bookEditionId != null && opts.bookId != null) {
    await touch(db, "bookEditions")
      .set({
        status: opts.isUpgrade ? "upgrading" : "downloading",
        searchAttempts: (eb) => eb("searchAttempts", "+", 1),
      })
      .where("id", "=", opts.bookEditionId)
      .executeTakeFirstOrThrow();
    await emitBook(opts.bookId);
  }
}

/**
 * Completed: downloading -> downloaded (or upgrading -> downloaded).
 * Called when download completes and the file lands.
 */
export async function setCompleted(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
  bookId?: number;
}): Promise<void> {
  if (opts.episodeId != null && opts.mediaId != null) {
    await db
      .updateTable("libraryEpisodes")
      .set({ status: "downloaded", downloadedAt: new Date(), searchAttempts: 0 })
      .where("id", "=", opts.episodeId)
      .where("mediaId", "=", opts.mediaId)
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  } else if (opts.mediaId != null) {
    await touch(db, "libraryMedia")
      .set({ status: "downloaded", searchAttempts: 0 })
      .where("id", "=", opts.mediaId)
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  } else if (opts.bookEditionId != null && opts.bookId != null) {
    await touch(db, "bookEditions")
      .set({ status: "downloaded" })
      .where("id", "=", opts.bookEditionId)
      .executeTakeFirstOrThrow();
    await emitBook(opts.bookId);
  }
}

/**
 * Rejected: downloaded -> wanted when import is rejected.
 */
export async function setRejected(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
  bookId?: number;
}): Promise<void> {
  if (opts.episodeId != null && opts.mediaId != null) {
    await db
      .updateTable("libraryEpisodes")
      .set({ status: "wanted" })
      .where("id", "=", opts.episodeId)
      .where("mediaId", "=", opts.mediaId)
      .where("status", "=", "downloaded")
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  } else if (opts.mediaId != null) {
    await touch(db, "libraryMedia")
      .set({ status: "wanted" })
      .where("id", "=", opts.mediaId)
      .where("status", "=", "downloaded")
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  } else if (opts.bookEditionId != null && opts.bookId != null) {
    await touch(db, "bookEditions")
      .set({ status: "wanted" })
      .where("id", "=", opts.bookEditionId)
      .where("status", "=", "downloaded")
      .executeTakeFirstOrThrow();
    await emitBook(opts.bookId);
  }
}

/**
 * Failed: downloading -> reopenedStatus (wanted or downloaded) or upgrading -> downloaded.
 */
export async function setFailed(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
  bookId?: number;
}): Promise<void> {
  if (opts.episodeId != null && opts.mediaId != null) {
    const next = await reopenedStatus({
      mediaId: opts.mediaId,
      episodeId: opts.episodeId,
    });
    await db
      .updateTable("libraryEpisodes")
      .set({ status: next })
      .where("id", "=", opts.episodeId)
      .where("mediaId", "=", opts.mediaId)
      .where("status", "=", "downloading")
      .execute();
    await db
      .updateTable("libraryEpisodes")
      .set({ status: "downloaded" })
      .where("id", "=", opts.episodeId)
      .where("mediaId", "=", opts.mediaId)
      .where("status", "=", "upgrading")
      .execute();
    await emitMedia(opts.mediaId);
  } else if (opts.mediaId != null) {
    const next = await reopenedStatus({
      mediaId: opts.mediaId,
      episodeId: null,
    });
    await touch(db, "libraryMedia")
      .set({ status: next })
      .where("id", "=", opts.mediaId)
      .where("status", "=", "downloading")
      .execute();
    await touch(db, "libraryMedia")
      .set({ status: "downloaded" })
      .where("id", "=", opts.mediaId)
      .where("status", "=", "upgrading")
      .execute();
    await emitMedia(opts.mediaId);
  } else if (opts.bookEditionId != null && opts.bookId != null) {
    await touch(db, "bookEditions")
      .set({ status: "wanted" })
      .where("id", "=", opts.bookEditionId)
      .where("status", "=", "downloading")
      .execute();
    await touch(db, "bookEditions")
      .set({ status: "downloaded" })
      .where("id", "=", opts.bookEditionId)
      .where("status", "=", "upgrading")
      .execute();
    await emitBook(opts.bookId);
  }
}

/**
 * Manual override (admin): set status directly.
 * wanted -> wanted special-cased to reopenedStatus; reset searchAttempts.
 */
export async function setManualStatus(opts: {
  mediaId?: number;
  episodeId?: number | null;
  status: "wanted" | "downloading" | "downloaded" | "skipped" | "upgrading";
}): Promise<void> {
  if (opts.episodeId != null && opts.mediaId != null) {
    const next =
      opts.status === "wanted"
        ? await reopenedStatus({ mediaId: opts.mediaId, episodeId: opts.episodeId })
        : opts.status;
    await db
      .updateTable("libraryEpisodes")
      .set({
        status: next,
        ...(opts.status === "wanted" ? { searchAttempts: 0 } : {}),
      })
      .where("id", "=", opts.episodeId)
      .where("mediaId", "=", opts.mediaId)
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  } else if (opts.mediaId != null) {
    const next =
      opts.status === "wanted"
        ? await reopenedStatus({ mediaId: opts.mediaId, episodeId: null })
        : opts.status;
    await touch(db, "libraryMedia")
      .set({
        status: next,
        ...(opts.status === "wanted" ? { searchAttempts: 0 } : {}),
      })
      .where("id", "=", opts.mediaId)
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  }
}

/**
 * Skip at cap: searchAttempts reached MAX -> status = skipped.
 */
export async function setSkipped(opts: {
  mediaId?: number;
  episodeId?: number | null;
  bookEditionId?: number;
  bookId?: number;
}): Promise<void> {
  if (opts.episodeId != null && opts.mediaId != null) {
    await db
      .updateTable("libraryEpisodes")
      .set({ status: "skipped" })
      .where("id", "=", opts.episodeId)
      .where("mediaId", "=", opts.mediaId)
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  } else if (opts.mediaId != null) {
    await touch(db, "libraryMedia")
      .set({ status: "skipped" })
      .where("id", "=", opts.mediaId)
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  } else if (opts.bookEditionId != null && opts.bookId != null) {
    await touch(db, "bookEditions")
      .set({ status: "skipped" })
      .where("id", "=", opts.bookEditionId)
      .executeTakeFirstOrThrow();
    await emitBook(opts.bookId);
  }
}

/**
 * Heal wanted with files: wanted -> downloaded for rows whose file is on disk.
 * Returns count of rows updated.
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
    const flags = await Promise.all(rows.map((row) => targetHasFileOnDisk(target(row))));
    return rows.filter((_, i) => flags[i]);
  };
  const [movieHits, episodeHits] = await Promise.all([
    onDisk(movies, (m) => ({ mediaId: m.id, episodeId: null })),
    onDisk(episodes, (e) => ({ mediaId: e.mediaId, episodeId: e.id })),
  ]);
  const [m, e] = await Promise.all([
    touch(db, "libraryMedia")
      .set({ status: "downloaded" })
      .where("id", "in", movieHits.map((r) => r.id))
      .where("status", "=", "wanted")
      .executeTakeFirstOrThrow(),
    db
      .updateTable("libraryEpisodes")
      .set({ status: "downloaded" })
      .where("id", "in", episodeHits.map((r) => r.id))
      .where("status", "=", "wanted")
      .executeTakeFirstOrThrow(),
  ]);
  for (const hit of movieHits) await emitMedia(hit.id);
  for (const hit of episodeHits) await emitMedia(hit.mediaId);
  return Number(m.numUpdatedRows) + Number(e.numUpdatedRows);
}

/**
 * End upgrade if idle: upgrading -> downloaded when no in-flight download.
 */
export async function endUpgradeIfIdle(opts: {
  mediaId?: number;
  episodeId?: number | null;
}): Promise<void> {
  if (opts.episodeId != null && opts.mediaId != null) {
    const epId = opts.episodeId;
    await db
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
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  } else if (opts.mediaId != null) {
    const mId = opts.mediaId;
    await touch(db, "libraryMedia")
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
      .executeTakeFirstOrThrow();
    await emitMedia(opts.mediaId);
  }
}
