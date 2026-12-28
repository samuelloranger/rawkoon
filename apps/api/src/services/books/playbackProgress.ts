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
    .selectFrom("bookEditions")
    .innerJoin("libraryBooks", "libraryBooks.id", "bookEditions.bookId")
    .select([
      "bookEditions.id",
      "bookEditions.offlineReady",
      "libraryBooks.id as bookId",
      "libraryBooks.title as bookTitle",
      "libraryBooks.authors as bookAuthors",
    ])
    .where("bookEditions.id", "=", id)
    .executeTakeFirst();
  if (!edition) return null;

  const chapters = await db
    .selectFrom("bookChapters")
    .innerJoin("bookFiles", "bookFiles.id", "bookChapters.bookFileId")
    .select([
      "bookChapters.index",
      "bookChapters.title",
      "bookChapters.startSecs",
      "bookChapters.endSecs",
      "bookFiles.id as fileId",
      "bookFiles.sizeBytes as fileSizeBytes",
      "bookFiles.sha256 as fileSha256",
      "bookFiles.filePath as fileFilePath",
    ])
    .where("bookChapters.editionId", "=", id)
    .orderBy("bookChapters.index", "asc")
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
    .selectFrom("bookFiles")
    .select("filePath")
    .where("id", "=", id)
    .executeTakeFirst()) ?? null;

export const listListeningProgress = async (userId: string) => {
  const rows = await db
    .selectFrom("bookListeningProgress")
    .innerJoin(
      "bookEditions",
      "bookEditions.id",
      "bookListeningProgress.editionId",
    )
    .innerJoin("libraryBooks", "libraryBooks.id", "bookEditions.bookId")
    .select([
      "bookListeningProgress.editionId",
      "bookListeningProgress.positionSecs",
      "bookListeningProgress.totalDurationSecs",
      "bookListeningProgress.finished",
      "bookListeningProgress.updatedAt",
      "libraryBooks.id as bookId",
      "libraryBooks.title as bookTitle",
      "libraryBooks.authors as bookAuthors",
      "libraryBooks.coverUrl as bookCoverUrl",
    ])
    .where("bookListeningProgress.userId", "=", userId)
    .orderBy("bookListeningProgress.updatedAt", "desc")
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
    .selectFrom("bookReadingProgress")
    .innerJoin(
      "bookEditions",
      "bookEditions.id",
      "bookReadingProgress.editionId",
    )
    .innerJoin("libraryBooks", "libraryBooks.id", "bookEditions.bookId")
    .select([
      "bookReadingProgress.editionId",
      "bookReadingProgress.fileId",
      "bookReadingProgress.spineIndex",
      "bookReadingProgress.spinePath",
      "bookReadingProgress.spineCount",
      "bookReadingProgress.scrollFraction",
      "bookReadingProgress.locator",
      "bookReadingProgress.finished",
      "bookReadingProgress.updatedAt",
      "libraryBooks.id as bookId",
      "libraryBooks.title as bookTitle",
      "libraryBooks.authors as bookAuthors",
      "libraryBooks.coverUrl as bookCoverUrl",
    ])
    .where("bookReadingProgress.userId", "=", userId)
    .orderBy("bookReadingProgress.updatedAt", "desc")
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
    .selectFrom("bookEditions")
    .select(["id", "bookId"])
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
      .selectFrom("bookListeningProgress")
      .select(["updatedAt", "positionSecs", "receivedAt"])
      .where("userId", "=", userId)
      .where("editionId", "=", editionId)
      .executeTakeFirst()) ?? null;
  if (existing && existing.updatedAt > updatedAt) return "stale";

  const deviceId = body.device_id ?? null;
  await db
    .insertInto("bookListeningProgress")
    .values({
      userId,
      editionId,
      positionSecs: body.position_secs,
      totalDurationSecs: body.total_duration_secs,
      finished: body.finished ?? false,
      updatedAt,
      receivedAt: now,
      deviceId,
    })
    .onConflict((oc) =>
      oc
        .columns(["userId", "editionId"])
        .doUpdateSet({
          positionSecs: body.position_secs,
          totalDurationSecs: body.total_duration_secs,
          updatedAt,
          receivedAt: now,
          deviceId,
          ...(body.finished === undefined ? {} : { finished: body.finished }),
        })
        // The stale pre-check races a concurrent save; the guard keeps the
        // newer client timestamp the winner whichever write commits first.
        .whereRef(
          "bookListeningProgress.updatedAt",
          "<=",
          "excluded.updatedAt",
        ),
    )
    .execute();

  await applyListeningCredit({
    userId,
    created: !existing,
    previous: existing
      ? {
          positionSecs: existing.positionSecs,
          receivedAt: existing.receivedAt,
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
      .selectFrom("bookReadingProgress")
      .select("updatedAt")
      .where("userId", "=", userId)
      .where("editionId", "=", editionId)
      .executeTakeFirst()) ?? null;
  if (existing && existing.updatedAt > updatedAt) return "stale";

  const baseData = {
    fileId: body.file_id ?? null,
    spineIndex: body.spine_index,
    spinePath: body.spine_path,
    spineCount: body.spine_count,
    // Clamped rather than rejected: a client that reports 1.0000001 after a
    // bounce-scroll should not lose its position over it.
    scrollFraction: Math.min(Math.max(body.scroll_fraction, 0), 1),
    locator: body.locator ?? null,
    updatedAt,
    receivedAt: now,
    deviceId: body.device_id ?? null,
  };

  await db
    .insertInto("bookReadingProgress")
    .values({
      ...baseData,
      userId,
      editionId,
      finished: body.finished ?? false,
    })
    .onConflict((oc) =>
      oc
        .columns(["userId", "editionId"])
        .doUpdateSet({
          ...baseData,
          ...(body.finished === undefined ? {} : { finished: body.finished }),
          updatedAt,
        })
        // Same race as the listening save: the newer client timestamp wins.
        .whereRef("bookReadingProgress.updatedAt", "<=", "excluded.updatedAt"),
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
