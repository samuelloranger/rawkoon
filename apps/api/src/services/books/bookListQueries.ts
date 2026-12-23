import { db } from "@rawkoon/api/db/client";
import { deleteLibraryBookWithRequests } from "@rawkoon/api/services/mediaRequests";
import { logActivity } from "@rawkoon/api/utils/activityLogs";
import {
  loadReadAtByBookId,
  resetBookProgress,
  setBookRead,
} from "@rawkoon/api/services/books/setBookRead";
import type { BookEditionKind } from "@rawkoon/shared/types";

type BookCollection = typeof db.orm.public.LibraryBook;

/** The relations every route that returns a full book carries (the Prisma 7 `bookInclude`). */
export const withBookIncludes = (c: BookCollection) =>
  c
    .include("editions", (e) =>
      e
        .include("bookQualityProfile", (p) => p.select("id", "name"))
        .include("files", (f) => f.select("id", "format"))
        .orderBy((x) => x.kind.asc()),
    )
    .include("metadataFields", (m) => m.select("field", "source"));

type ListQuery = {
  q?: string;
  kind?: BookEditionKind;
  status?: string;
  page?: number;
  limit?: number;
  sort_by?: string;
  sort_dir?: string;
};

export async function listBooksPage(userId: string, query: ListQuery) {
  const { q, kind, status, page, limit, sort_by, sort_dir } = query;

  // Each filter applies only when the request gives it a value.
  const filtered = db.orm.public.LibraryBook.with(
    (b) => q && b.where((r) => r.title.ilike(`%${q}%`)),
  ).with(
    (b) =>
      (kind || status) &&
      b.where((r) =>
        r.editions.some({
          ...(kind ? { kind } : {}),
          ...(status ? { status } : {}),
        }),
      ),
  );

  const dir = sort_dir === "asc" ? "asc" : "desc";
  const sorted =
    sort_by === "title"
      ? filtered.orderBy((b) =>
          dir === "asc" ? b.listTitle.asc() : b.listTitle.desc(),
        )
      : sort_by === "year"
        ? filtered.orderBy((b) =>
            dir === "asc" ? b.listYear.asc() : b.listYear.desc(),
          )
        : filtered.orderBy((b) =>
            dir === "asc" ? b.addedAt.asc() : b.addedAt.desc(),
          );

  const take = Math.min(200, Math.max(1, limit ?? 50));
  const skip = Math.max(0, ((page ?? 1) - 1) * take);

  const [total, rows] = await Promise.all([
    filtered.aggregate((a) => ({ n: a.count() })).then((r) => r.n),
    withBookIncludes(sorted)
      .offset(skip)
      .limit(take + 1)
      .all(),
  ]);

  const hasMore = rows.length > take;
  const listed = hasMore ? rows.slice(0, take) : rows;
  const readAt = await loadReadAtByBookId(
    db,
    userId,
    listed.map((b) => b.id),
  );
  return { listed, total, hasMore, readAt };
}

export const findLibraryBooksByVolumeIds = (volumeIds: string[]) =>
  db.orm.public.LibraryBook.where((b) => b.googleVolumeId.in(volumeIds))
    .select("id", "googleVolumeId")
    .all();

export const findBookDetail = (id: number) =>
  withBookIncludes(db.orm.public.LibraryBook.whereUnique({ id })).first();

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
  const existing = await db.orm.public.LibraryBook.whereUnique({ id })
    .select("id", "title", "publishedYear")
    .first();
  if (!existing) return false;
  // A grab still downloading can never import once its edition is gone.
  const pending = await db.orm.public.DownloadHistory.where({
    completedAt: null,
    failed: false,
  })
    .where((d) => d.bookEdition.some({ bookId: id }))
    .select("id", "torrentHash")
    .all();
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
