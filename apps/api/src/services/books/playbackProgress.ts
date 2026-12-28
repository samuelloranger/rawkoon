import { db } from "@rawkoon/api/db/kysely";
import {
  AUTO_SYNC_DEVICE_ID,
  scheduleProgressSync,
} from "@rawkoon/api/services/books/progressAutoSync";
import { applyListeningCredit } from "@rawkoon/api/services/books/listeningStats";

/**
 * A client timestamp is trusted backwards but not forwards.
 *
 * Last-write-wins uses the client `updated_at`, so a device clock set years in
 * the future would otherwise win every sync forever.
 */
export const clampClientTimestamp = (clientIso: string, now: Date): Date => {
  const parsed = new Date(clientIso);
  if (Number.isNaN(parsed.getTime())) return now;
  return parsed.getTime() > now.getTime() ? now : parsed;
};

export const findManifestEdition = async (id: number) => {
  const edition = await db
    .selectFrom("book_editions")
    .innerJoin("library_books", "library_books.id", "book_editions.book_id")
    .select([
      "book_editions.id",
      "book_editions.offline_ready as offlineReady",
      "library_books.id as bookId",
      "library_books.title as bookTitle",
      "library_books.authors as bookAuthors",
    ])
    .where("book_editions.id", "=", id)
    .executeTakeFirst();
  if (!edition) return null;

  const chapters = await db
    .selectFrom("book_chapters")
    .innerJoin("book_files", "book_files.id", "book_chapters.book_file_id")
    .select([
      "book_chapters.index",
      "book_chapters.title",
      "book_chapters.start_secs as startSecs",
      "book_chapters.end_secs as endSecs",
      "book_files.id as fileId",
      "book_files.size_bytes as fileSizeBytes",
      "book_files.sha256 as fileSha256",
      "book_files.file_path as fileFilePath",
    ])
    .where("book_chapters.edition_id", "=", id)
    .orderBy("book_chapters.index", "asc")
    .execute();

  return {
    id: edition.id,
    offlineReady: edition.offlineReady,
    book: {
      id: edition.bookId,
      title: edition.bookTitle,
      authors: edition.bookAuthors,
    },
    chapters: chapters.map((c) => ({
      index: c.index,
      title: c.title,
      startSecs: c.startSecs,
      endSecs: c.endSecs,
      bookFile: {
        id: c.fileId,
        sizeBytes: c.fileSizeBytes,
        sha256: c.fileSha256,
        filePath: c.fileFilePath,
      },
    })),
  };
};

export const findBookFilePath = async (id: number) =>
  (await db
    .selectFrom("book_files")
    .select("file_path as filePath")
    .where("id", "=", id)
    .executeTakeFirst()) ?? null;

export const listListeningProgress = async (userId: string) => {
  const rows = await db
    .selectFrom("book_listening_progress")
    .innerJoin(
      "book_editions",
      "book_editions.id",
      "book_listening_progress.edition_id",
    )
    .innerJoin("library_books", "library_books.id", "book_editions.book_id")
    .select([
      "book_listening_progress.edition_id as editionId",
      "book_listening_progress.position_secs as positionSecs",
      "book_listening_progress.total_duration_secs as totalDurationSecs",
      "book_listening_progress.finished",
      "book_listening_progress.updated_at as updatedAt",
      "library_books.id as bookId",
      "library_books.title as bookTitle",
      "library_books.authors as bookAuthors",
      "library_books.cover_url as bookCoverUrl",
    ])
    .where("book_listening_progress.user_id", "=", userId)
    .orderBy("book_listening_progress.updated_at", "desc")
    .execute();
  return rows.map((r) => ({
    editionId: r.editionId,
    positionSecs: r.positionSecs,
    totalDurationSecs: r.totalDurationSecs,
    finished: r.finished,
    updatedAt: r.updatedAt,
    edition: {
      book: {
        id: r.bookId,
        title: r.bookTitle,
        authors: r.bookAuthors,
        coverUrl: r.bookCoverUrl,
      },
    },
  }));
};

export const listReadingProgress = async (userId: string) => {
  const rows = await db
    .selectFrom("book_reading_progress")
    .innerJoin(
      "book_editions",
      "book_editions.id",
      "book_reading_progress.edition_id",
    )
    .innerJoin("library_books", "library_books.id", "book_editions.book_id")
    .select([
      "book_reading_progress.edition_id as editionId",
      "book_reading_progress.file_id as fileId",
      "book_reading_progress.spine_index as spineIndex",
      "book_reading_progress.spine_path as spinePath",
      "book_reading_progress.spine_count as spineCount",
      "book_reading_progress.scroll_fraction as scrollFraction",
      "book_reading_progress.locator",
      "book_reading_progress.finished",
      "book_reading_progress.updated_at as updatedAt",
      "library_books.id as bookId",
      "library_books.title as bookTitle",
      "library_books.authors as bookAuthors",
      "library_books.cover_url as bookCoverUrl",
    ])
    .where("book_reading_progress.user_id", "=", userId)
    .orderBy("book_reading_progress.updated_at", "desc")
    .execute();
  return rows.map((r) => ({
    editionId: r.editionId,
    fileId: r.fileId,
    spineIndex: r.spineIndex,
    spinePath: r.spinePath,
    spineCount: r.spineCount,
    scrollFraction: r.scrollFraction,
    locator: r.locator,
    finished: r.finished,
    updatedAt: r.updatedAt,
    edition: {
      book: {
        id: r.bookId,
        title: r.bookTitle,
        authors: r.bookAuthors,
        coverUrl: r.bookCoverUrl,
      },
    },
  }));
};

const findEditionForProgress = async (id: number) =>
  (await db
    .selectFrom("book_editions")
    .select(["id", "book_id as bookId"])
    .where("id", "=", id)
    .executeTakeFirst()) ?? null;

type ListeningBody = {
  position_secs: number;
  total_duration_secs: number;
  finished?: boolean;
  updated_at: string;
  device_id?: string;
};

export type SaveListeningResult = "edition_not_found" | "stale" | "applied";

export async function saveListeningProgress(
  userId: string,
  editionId: number,
  body: ListeningBody,
): Promise<SaveListeningResult> {
  const edition = await findEditionForProgress(editionId);
  if (!edition) return "edition_not_found";

  const now = new Date();
  const updatedAt = clampClientTimestamp(body.updated_at, now);

  const existing =
    (await db
      .selectFrom("book_listening_progress")
      .select(["updated_at", "position_secs", "received_at"])
      .where("user_id", "=", userId)
      .where("edition_id", "=", editionId)
      .executeTakeFirst()) ?? null;
  if (existing && existing.updated_at > updatedAt) return "stale";

  const deviceId = body.device_id ?? null;
  await db
    .insertInto("book_listening_progress")
    .values({
      user_id: userId,
      edition_id: editionId,
      position_secs: body.position_secs,
      total_duration_secs: body.total_duration_secs,
      finished: body.finished ?? false,
      updated_at: updatedAt,
      received_at: now,
      device_id: deviceId,
    })
    .onConflict((oc) =>
      oc
        .columns(["user_id", "edition_id"])
        .doUpdateSet({
          position_secs: body.position_secs,
          total_duration_secs: body.total_duration_secs,
          updated_at: updatedAt,
          received_at: now,
          device_id: deviceId,
          ...(body.finished === undefined ? {} : { finished: body.finished }),
        })
        // The stale pre-check races a concurrent save; the guard keeps the
        // newer client timestamp the winner whichever write commits first.
        .whereRef(
          "book_listening_progress.updated_at",
          "<=",
          "excluded.updated_at",
        ),
    )
    .execute();

  await applyListeningCredit({
    userId,
    created: !existing,
    previous: existing
      ? {
          positionSecs: existing.position_secs,
          receivedAt: existing.received_at,
        }
      : null,
    newPosition: body.position_secs,
    receivedAt: now,
  });

  if (body.device_id !== AUTO_SYNC_DEVICE_ID)
    void scheduleProgressSync({
      userId,
      bookId: edition.bookId,
      direction: "listen_to_read",
    });

  return "applied";
}

type ReadingBody = {
  file_id?: number | null;
  spine_index: number;
  spine_path: string;
  spine_count: number;
  scroll_fraction: number;
  locator?: string | null;
  finished?: boolean;
  updated_at: string;
  device_id?: string;
};

export type SaveReadingResult =
  "edition_not_found" | "spine_out_of_range" | "stale" | "applied";

export async function saveReadingProgress(
  userId: string,
  editionId: number,
  body: ReadingBody,
): Promise<SaveReadingResult> {
  const edition = await findEditionForProgress(editionId);
  if (!edition) return "edition_not_found";

  if (body.spine_index < 0 || body.spine_index >= body.spine_count) {
    return "spine_out_of_range";
  }

  const now = new Date();
  const updatedAt = clampClientTimestamp(body.updated_at, now);

  const existing =
    (await db
      .selectFrom("book_reading_progress")
      .select("updated_at")
      .where("user_id", "=", userId)
      .where("edition_id", "=", editionId)
      .executeTakeFirst()) ?? null;
  if (existing && existing.updated_at > updatedAt) return "stale";

  const baseData = {
    file_id: body.file_id ?? null,
    spine_index: body.spine_index,
    spine_path: body.spine_path,
    spine_count: body.spine_count,
    // Clamped rather than rejected: a client that reports 1.0000001 after a
    // bounce-scroll should not lose its position over it.
    scroll_fraction: Math.min(Math.max(body.scroll_fraction, 0), 1),
    locator: body.locator ?? null,
    updated_at: updatedAt,
    received_at: now,
    device_id: body.device_id ?? null,
  };

  await db
    .insertInto("book_reading_progress")
    .values({
      ...baseData,
      user_id: userId,
      edition_id: editionId,
      finished: body.finished ?? false,
    })
    .onConflict((oc) =>
      oc
        .columns(["user_id", "edition_id"])
        .doUpdateSet({
          ...baseData,
          ...(body.finished === undefined ? {} : { finished: body.finished }),
          updated_at: updatedAt,
        })
        // Same race as the listening save: the newer client timestamp wins.
        .whereRef(
          "book_reading_progress.updated_at",
          "<=",
          "excluded.updated_at",
        ),
    )
    .execute();

  if (body.device_id !== AUTO_SYNC_DEVICE_ID)
    void scheduleProgressSync({
      userId,
      bookId: edition.bookId,
      direction: "read_to_listen",
    });

  return "applied";
}
