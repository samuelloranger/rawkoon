import type { Kysely } from "kysely";
import type { DB } from "@rawkoon/api/db/types";

/**
 * Per-user "I finished this book" flag.
 *
 * Progress lives per edition (ebook spine vs audiobook seconds). The flag is
 * on the book, so marking read wipes every edition this user has started.
 * Unmarking drops the badge only — wiped progress is not restored.
 */

export type SetBookReadDb = {
  libraryBook: {
    findUnique: (args: {
      where: { id: number };
      select: { id: true };
    }) => Promise<{ id: number } | null>;
  };
  bookEdition: {
    findMany: (args: {
      where: { bookId: number };
      select: { id: true };
    }) => Promise<{ id: number }[]>;
  };
  bookReadState: {
    upsert: (args: {
      where: { userId_bookId: { userId: string; bookId: number } };
      create: { userId: string; bookId: number; readAt: Date };
      update: { readAt: Date };
    }) => Promise<{ readAt: Date }>;
    deleteMany: (args: {
      where: { userId: string; bookId: number };
    }) => Promise<unknown>;
  };
  bookListeningProgress: {
    deleteMany: (args: {
      where: { userId: string; editionId: { in: number[] } };
    }) => Promise<unknown>;
  };
  bookReadingProgress: {
    deleteMany: (args: {
      where: { userId: string; editionId: { in: number[] } };
    }) => Promise<unknown>;
  };
  $transaction: <T>(
    fn: (tx: Omit<SetBookReadDb, "libraryBook" | "$transaction">) => Promise<T>,
  ) => Promise<T>;
};

export type ReadAtLookupDb = {
  bookReadState: {
    findMany: (args: {
      where: { userId: string; bookId: { in: number[] } };
      select: { bookId: true; readAt: true };
    }) => Promise<{ bookId: number; readAt: Date }[]>;
  };
};

export type SetBookReadResult =
  { ok: true; readAt: Date | null } | { ok: false; reason: "not_found" };

type ProgressWipeDb = Pick<
  SetBookReadDb,
  "bookEdition" | "bookListeningProgress" | "bookReadingProgress"
>;

async function wipeEditionProgress(
  tx: ProgressWipeDb,
  userId: string,
  bookId: number,
): Promise<void> {
  const editions = await tx.bookEdition.findMany({
    where: { bookId },
    select: { id: true },
  });
  const editionIds = editions.map((e) => e.id);
  if (editionIds.length === 0) return;
  await tx.bookListeningProgress.deleteMany({
    where: { userId, editionId: { in: editionIds } },
  });
  await tx.bookReadingProgress.deleteMany({
    where: { userId, editionId: { in: editionIds } },
  });
}

/** Clears this user's ebook and audiobook progress without touching the read flag. */
export async function resetBookProgress(
  db: SetBookReadDb,
  opts: { userId: string; bookId: number },
): Promise<SetBookReadResult> {
  const book = await db.libraryBook.findUnique({
    where: { id: opts.bookId },
    select: { id: true },
  });
  if (!book) return { ok: false, reason: "not_found" };
  await db.$transaction((tx) =>
    wipeEditionProgress(tx, opts.userId, opts.bookId),
  );
  return { ok: true, readAt: null };
}

export async function setBookRead(
  db: SetBookReadDb,
  opts: { userId: string; bookId: number; read: boolean },
): Promise<SetBookReadResult> {
  const book = await db.libraryBook.findUnique({
    where: { id: opts.bookId },
    select: { id: true },
  });
  if (!book) return { ok: false, reason: "not_found" };

  if (!opts.read) {
    await db.$transaction(async (tx) => {
      await tx.bookReadState.deleteMany({
        where: { userId: opts.userId, bookId: opts.bookId },
      });
    });
    return { ok: true, readAt: null };
  }

  const now = new Date();
  const row = await db.$transaction(async (tx) => {
    const saved = await tx.bookReadState.upsert({
      where: { userId_bookId: { userId: opts.userId, bookId: opts.bookId } },
      create: { userId: opts.userId, bookId: opts.bookId, readAt: now },
      update: { readAt: now },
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
  const rows = await db.bookReadState.findMany({
    where: { userId, bookId: { in: bookIds } },
    select: { bookId: true, readAt: true },
  });
  return new Map(rows.map((r) => [r.bookId, r.readAt]));
}

/**
 * Kysely siblings of the functions above, for callers that hold a Kysely
 * client. The Prisma-shaped versions stay until their callers move over.
 */
async function wipeProgressWith(
  client: Kysely<DB>,
  userId: string,
  bookId: number,
): Promise<void> {
  const editions = await client
    .selectFrom("book_editions")
    .select("id")
    .where("book_id", "=", bookId)
    .execute();
  const editionIds = editions.map((e) => e.id);
  if (editionIds.length === 0) return;
  await client
    .deleteFrom("book_listening_progress")
    .where("user_id", "=", userId)
    .where("edition_id", "in", editionIds)
    .execute();
  await client
    .deleteFrom("book_reading_progress")
    .where("user_id", "=", userId)
    .where("edition_id", "in", editionIds)
    .execute();
}

/** Kysely `resetBookProgress`: clears this user's progress and keeps the read flag. */
export async function resetBookProgressKysely(
  client: Kysely<DB>,
  opts: { userId: string; bookId: number },
): Promise<SetBookReadResult> {
  const book = await client
    .selectFrom("library_books")
    .select("id")
    .where("id", "=", opts.bookId)
    .executeTakeFirst();
  if (!book) return { ok: false, reason: "not_found" };
  await client
    .transaction()
    .execute((trx) => wipeProgressWith(trx, opts.userId, opts.bookId));
  return { ok: true, readAt: null };
}

/** Kysely `setBookRead`. */
export async function setBookReadKysely(
  client: Kysely<DB>,
  opts: { userId: string; bookId: number; read: boolean },
): Promise<SetBookReadResult> {
  const book = await client
    .selectFrom("library_books")
    .select("id")
    .where("id", "=", opts.bookId)
    .executeTakeFirst();
  if (!book) return { ok: false, reason: "not_found" };

  if (!opts.read) {
    await client.transaction().execute(async (trx) => {
      await trx
        .deleteFrom("book_read_states")
        .where("user_id", "=", opts.userId)
        .where("book_id", "=", opts.bookId)
        .execute();
    });
    return { ok: true, readAt: null };
  }

  const now = new Date();
  const readAt = await client.transaction().execute(async (trx) => {
    const saved = await trx
      .insertInto("book_read_states")
      .values({ user_id: opts.userId, book_id: opts.bookId, read_at: now })
      .onConflict((oc) =>
        oc.columns(["user_id", "book_id"]).doUpdateSet({ read_at: now }),
      )
      .returning("read_at")
      .executeTakeFirstOrThrow();
    await wipeProgressWith(trx, opts.userId, opts.bookId);
    return saved.read_at;
  });

  return { ok: true, readAt };
}

/** Kysely `loadReadAtByBookId`. */
export async function loadReadAtByBookIdKysely(
  client: Kysely<DB>,
  userId: string,
  bookIds: number[],
): Promise<Map<number, Date>> {
  if (bookIds.length === 0) return new Map();
  const rows = await client
    .selectFrom("book_read_states")
    .select(["book_id", "read_at"])
    .where("user_id", "=", userId)
    .where("book_id", "in", bookIds)
    .execute();
  return new Map(rows.map((r) => [r.book_id, r.read_at]));
}
