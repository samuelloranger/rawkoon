import { prisma } from "@rawkoon/api/db";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import { deleteLibraryBookWithRequests } from "@rawkoon/api/services/mediaRequests";
import { logActivity } from "@rawkoon/api/utils/activityLogs";
import {
  loadReadAtByBookId,
  resetBookProgress,
  setBookRead,
} from "@rawkoon/api/services/books/setBookRead";
import type { BookEditionKind } from "@rawkoon/shared/types";

type ListQuery = {
  q?: string;
  kind?: BookEditionKind;
  status?: string;
  page?: number;
  limit?: number;
  sort_by?: string;
  sort_dir?: string;
};

/** The books a list query matches. An edition filter needs one edition to match both kind and status. */
function matchingBooks(
  q: string | undefined,
  kind: BookEditionKind | undefined,
  status: string | undefined,
) {
  let query = db.selectFrom("library_books");
  if (q) query = query.where("library_books.title", "ilike", `%${q}%`);
  if (kind || status)
    query = query.where((eb) => {
      let edition = eb
        .selectFrom("book_editions")
        .select("book_editions.id")
        .whereRef("book_editions.book_id", "=", "library_books.id");
      if (kind) edition = edition.where("book_editions.kind", "=", kind);
      if (status) edition = edition.where("book_editions.status", "=", status);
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
    .selectFrom("book_editions")
    .selectAll()
    .where("book_id", "in", ids)
    .orderBy("kind", "asc")
    .execute();
  const editionIds = editionRows.map((e) => e.id);
  const profileIds = [
    ...new Set(
      editionRows
        .map((e) => e.book_quality_profile_id)
        .filter((id): id is number => id !== null),
    ),
  ];
  const [profiles, files, metadata] = await Promise.all([
    profileIds.length === 0
      ? []
      : db
          .selectFrom("book_quality_profiles")
          .select(["id", "name"])
          .where("id", "in", profileIds)
          .execute(),
    editionIds.length === 0
      ? []
      : db
          .selectFrom("book_files")
          .select(["id", "format", "edition_id"])
          .where("edition_id", "in", editionIds)
          .execute(),
    db
      .selectFrom("book_metadata_fields")
      .select(["book_id", "field", "source"])
      .where("book_id", "in", ids)
      .execute(),
  ]);

  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const filesByEdition = Map.groupBy(files, (f) => f.edition_id);
  const editionsByBook = Map.groupBy(editionRows, (e) => e.book_id);
  const metadataByBook = Map.groupBy(metadata, (m) => m.book_id);

  return books.map((book) => ({
    ...book,
    editions: (editionsByBook.get(book.id) ?? []).map((e) => ({
      ...camelRow(e),
      bookQualityProfile:
        e.book_quality_profile_id === null
          ? null
          : (profileById.get(e.book_quality_profile_id) ?? null),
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
      ? "library_books.list_title"
      : sort_by === "year"
        ? "library_books.list_year"
        : "library_books.added_at";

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
  const listed = await withBookRelations(
    (hasMore ? rows.slice(0, take) : rows).map(camelRow),
  );
  const readAt = await loadReadAtByBookId(
    prisma,
    userId,
    listed.map((b) => b.id),
  );
  return { listed, total, hasMore, readAt };
}

export const findLibraryBooksByVolumeIds = async (volumeIds: string[]) =>
  await db
    .selectFrom("library_books")
    .select(["id", "google_volume_id as googleVolumeId"])
    .where("google_volume_id", "in", volumeIds)
    .execute();

export const findBookDetail = async (id: number) => {
  const row = await db
    .selectFrom("library_books")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row) return null;
  const [book] = await withBookRelations([camelRow(row)]);
  return book ?? null;
};

export async function findBookDetailWithReadAt(userId: string, id: number) {
  const book = await findBookDetail(id);
  if (!book) return null;
  const readAt = await loadReadAtByBookId(prisma, userId, [book.id]);
  return { book, readAt: readAt.get(book.id) ?? null };
}

export async function markBookRead(userId: string, id: number, read: boolean) {
  const result = await setBookRead(prisma, { userId, bookId: id, read });
  if (!result.ok) return null;
  const book = await findBookDetail(id);
  if (!book) return null;
  return { book, readAt: result.readAt };
}

export async function resetProgressForBook(
  userId: string,
  id: number,
): Promise<boolean> {
  const result = await resetBookProgress(prisma, { userId, bookId: id });
  return result.ok;
}

export async function removeBook(
  id: number,
  /** The acting user, recorded in the activity log. */
  userId?: string | null,
): Promise<boolean> {
  const existing = await db
    .selectFrom("library_books")
    .select(["id", "title", "published_year as publishedYear"])
    .where("id", "=", id)
    .executeTakeFirst();
  if (!existing) return false;
  // A grab still downloading can never import once its edition is gone.
  const pending = await db
    .selectFrom("download_history")
    .innerJoin(
      "book_editions",
      "book_editions.id",
      "download_history.book_edition_id",
    )
    .select([
      "download_history.id",
      "download_history.torrent_hash as torrentHash",
    ])
    .where("book_editions.book_id", "=", id)
    .where("download_history.completed_at", "is", null)
    .where("download_history.failed", "=", false)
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
