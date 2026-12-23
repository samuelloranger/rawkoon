/**
 * Per-user "I finished this book" flag.
 *
 * Progress lives per edition (ebook spine vs audiobook seconds). The flag is
 * on the book, so marking read wipes every edition this user has started.
 * Unmarking drops the badge only — wiped progress is not restored.
 */

import type { db } from "@rawkoon/api/db/client";

export type SetBookReadDb = Pick<typeof db, "orm" | "transaction">;

export type ReadAtLookupDb = Pick<typeof db, "orm">;

export type SetBookReadResult =
  { ok: true; readAt: Date | null } | { ok: false; reason: "not_found" };

type ProgressWipeDb = Pick<typeof db, "orm">;

async function wipeEditionProgress(
  tx: ProgressWipeDb,
  userId: string,
  bookId: number,
): Promise<void> {
  const editions = await tx.orm.public.BookEdition.where({ bookId })
    .select("id")
    .all();
  const editionIds = editions.map((e) => e.id);
  if (editionIds.length === 0) return;
  await tx.orm.public.BookListeningProgress.where({ userId })
    .where((r) => r.editionId.in(editionIds))
    .deleteAndCount();
  await tx.orm.public.BookReadingProgress.where({ userId })
    .where((r) => r.editionId.in(editionIds))
    .deleteAndCount();
}

/** Clears this user's ebook and audiobook progress without touching the read flag. */
export async function resetBookProgress(
  db: SetBookReadDb,
  opts: { userId: string; bookId: number },
): Promise<SetBookReadResult> {
  const book = await db.orm.public.LibraryBook.whereUnique({
    id: opts.bookId,
  })
    .select("id")
    .first();
  if (!book) return { ok: false, reason: "not_found" };
  await db.transaction((tx) =>
    wipeEditionProgress(tx, opts.userId, opts.bookId),
  );
  return { ok: true, readAt: null };
}

export async function setBookRead(
  db: SetBookReadDb,
  opts: { userId: string; bookId: number; read: boolean },
): Promise<SetBookReadResult> {
  const book = await db.orm.public.LibraryBook.whereUnique({
    id: opts.bookId,
  })
    .select("id")
    .first();
  if (!book) return { ok: false, reason: "not_found" };

  if (!opts.read) {
    await db.transaction(async (tx) => {
      await tx.orm.public.BookReadState.where({
        userId: opts.userId,
        bookId: opts.bookId,
      }).deleteAndCount();
    });
    return { ok: true, readAt: null };
  }

  const now = new Date();
  const row = await db.transaction(async (tx) => {
    const saved = await tx.orm.public.BookReadState.upsert({
      create: { userId: opts.userId, bookId: opts.bookId, readAt: now },
      update: { readAt: now },
      conflictOn: ["userId", "bookId"],
    });
    await wipeEditionProgress(tx, opts.userId, opts.bookId);
    return saved;
  });

  return { ok: true, readAt: row.readAt };
}

export async function loadReadAtByBookId(
  db: ReadAtLookupDb,
  userId: string,
  bookIds: number[],
): Promise<Map<number, Date>> {
  if (bookIds.length === 0) return new Map();
  const rows = await db.orm.public.BookReadState.where({ userId })
    .where((r) => r.bookId.in(bookIds))
    .select("bookId", "readAt")
    .all();
  return new Map(rows.map((r) => [r.bookId, r.readAt]));
}
