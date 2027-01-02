import { db } from "@rawkoon/api/db/kysely";
import { deleteLibraryBookWithRequests } from "@rawkoon/api/services/mediaRequests";
import { logActivity } from "@rawkoon/api/utils/activityLogs";
import { containsLikePattern } from "@rawkoon/api/utils/likePattern";
import {
  loadReadAtByBookId,
  resetBookProgress,
  setBookRead,
} from "@rawkoon/api/services/books/setBookRead";
import type { BookEditionKind, BookEditionStatus } from "@rawkoon/shared/types";

type ListQuery = {
  q?: string;
  kind?: BookEditionKind;
  status?: BookEditionStatus;
  page?: number;
  limit?: number;
  sort_by?: string;
  sort_dir?: string;
};

/** The books a list query matches. An edition filter needs one edition to match both kind and status. */
function matchingBooks(
  q: string | undefined,
  kind: BookEditionKind | undefined,
  status: BookEditionStatus | undefined,
) {
  let query = db.selectFrom("libraryBooks");
  const pattern = q ? containsLikePattern(q) : null;
  if (pattern) query = query.where("libraryBooks.title", "ilike", pattern);
  if (kind || status)
    query = query.where((eb) => {
      let edition = eb
        .selectFrom("bookEditions")
        .select("bookEditions.id")
        .whereRef("bookEditions.bookId", "=", "libraryBooks.id");
      if (kind) edition = edition.where("bookEditions.kind", "=", kind);
      if (status) edition = edition.where("bookEditions.status", "=", status);
      return eb.exists(edition);
    });
  return query;
}

/**
 * Adds what the book include returned: editions in kind order with their
 * profile name and file formats, and the metadata provenance fields.
 */
export async function withBookRelations<B extends { id: number }>(books: B[]) {
  if (books.length === 0) return [];
  const ids = books.map((b) => b.id);

  const editionRows = await db
    .selectFrom("bookEditions")
    .selectAll()
    .where("bookId", "in", ids)
    .orderBy("kind", "asc")
    .execute();
  const editionIds = editionRows.map((e) => e.id);
  const profileIds = [
    ...new Set(
      editionRows
        .map((e) => e.bookQualityProfileId)
        .filter((id): id is number => id !== null),
    ),
  ];
  const [profiles, files, metadata] = await Promise.all([
    profileIds.length === 0
      ? []
      : db
          .selectFrom("bookQualityProfiles")
          .select(["id", "name"])
          .where("id", "in", profileIds)
          .execute(),
    editionIds.length === 0
      ? []
      : db
          .selectFrom("bookFiles")
          .select(["id", "format", "editionId"])
          .where("editionId", "in", editionIds)
          .execute(),
    db
      .selectFrom("bookMetadataFields")
      .select(["bookId", "field", "source"])
      .where("bookId", "in", ids)
      .execute(),
  ]);

  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const filesByEdition = Map.groupBy(files, (f) => f.editionId);
  const editionsByBook = Map.groupBy(editionRows, (e) => e.bookId);
  const metadataByBook = Map.groupBy(metadata, (m) => m.bookId);

  return books.map((book) => ({
    ...book,
    editions: (editionsByBook.get(book.id) ?? []).map((e) => ({
      ...e,
      bookQualityProfile:
        e.bookQualityProfileId === null
          ? null
          : (profileById.get(e.bookQualityProfileId) ?? null),
      files: (filesByEdition.get(e.id) ?? []).map(({ id, format }) => ({
        id,
        format,
      })),
    })),
    metadataFields: (metadataByBook.get(book.id) ?? []).map(
      ({ field, source }) => ({ field, source }),
    ),
  }));
}

export async function listBooksPage(userId: string, query: ListQuery) {
  const { q, kind, status, page, limit, sort_by, sort_dir } = query;

  const dir = sort_dir === "asc" ? "asc" : "desc";
  const orderColumn =
    sort_by === "title"
      ? "libraryBooks.listTitle"
      : sort_by === "year"
        ? "libraryBooks.listYear"
        : "libraryBooks.addedAt";

  const take = Math.min(200, Math.max(1, limit ?? 50));
  const skip = Math.max(0, ((page ?? 1) - 1) * take);

  const [counted, rows] = await Promise.all([
    matchingBooks(q, kind, status)
      .select((eb) => eb.fn.countAll().as("total"))
      .executeTakeFirstOrThrow(),
    matchingBooks(q, kind, status)
      .selectAll()
      .orderBy(orderColumn, dir)
      .offset(skip)
      .limit(take + 1)
      .execute(),
  ]);
  const total = Number(counted.total);

  const hasMore = rows.length > take;
  const listed = await withBookRelations(hasMore ? rows.slice(0, take) : rows);
  const readAt = await loadReadAtByBookId(
    db,
    userId,
    listed.map((b) => b.id),
  );
  return { listed, total, hasMore, readAt };
}

export const findLibraryBooksByVolumeIds = async (volumeIds: string[]) =>
  await db
    .selectFrom("libraryBooks")
    .select(["id", "googleVolumeId"])
    .where("googleVolumeId", "in", volumeIds)
    .execute();

export const findBookDetail = async (id: number) => {
  const row = await db
    .selectFrom("libraryBooks")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row) return null;
  const [book] = await withBookRelations([row]);
  return book ?? null;
};

export async function findBookDetailWithReadAt(userId: string, id: number) {
  const book = await findBookDetail(id);
  if (!book) return null;
  const readAt = await loadReadAtByBookId(db, userId, [book.id]);
  return { book, readAt: readAt.get(book.id) ?? null };
}

export async function markBookRead(userId: string, id: number, read: boolean) {
  const result = await setBookRead(db, { userId, bookId: id, read });
  if (!result.ok) return null;
  const book = await findBookDetail(id);
  if (!book) return null;
  return { book, readAt: result.readAt };
}

export async function resetProgressForBook(
  userId: string,
  id: number,
): Promise<boolean> {
  const result = await resetBookProgress(db, { userId, bookId: id });
  return result.ok;
}

export async function removeBook(
  id: number,
  /** The acting user, recorded in the activity log. */
  userId?: string | null,
): Promise<boolean> {
  const existing = await db
    .selectFrom("libraryBooks")
    .select(["id", "title", "publishedYear"])
    .where("id", "=", id)
    .executeTakeFirst();
  if (!existing) return false;
  // A grab still downloading can never import once its edition is gone.
  const pending = await db
    .selectFrom("downloadHistory")
    .innerJoin(
      "bookEditions",
      "bookEditions.id",
      "downloadHistory.bookEditionId",
    )
    .select(["downloadHistory.id", "downloadHistory.torrentHash"])
    .where("bookEditions.bookId", "=", id)
    .where("downloadHistory.completedAt", "is", null)
    .where("downloadHistory.failed", "=", false)
    .execute();
  const { abandonPendingDownloads } = await import(
    "@rawkoon/api/services/seeding/seedSweep"
  );
  await abandonPendingDownloads(pending);
  // Editions and files cascade; library files on disk are left alone,
  // matching how removing a library media item behaves. Completed grabs keep
  // their rows (book_edition_id → NULL) so their torrents seed to target.
  await deleteLibraryBookWithRequests(id);

  // Defence in depth: logActivity already swallows enqueue errors, but a
  // logging failure must never fail a delete that has already happened.
  try {
    await logActivity({
      type: "book_deleted",
      userId: userId ?? null,
      payload: {
        book_id: existing.id,
        title: existing.title,
        year: existing.publishedYear,
      },
    });
  } catch (error) {
    console.warn("[Books] Failed to log book deletion:", error);
  }
  return true;
}
