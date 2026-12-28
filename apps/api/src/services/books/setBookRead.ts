import type { Kysely } from "kysely";
import type { DB } from "@rawkoon/api/db/types";

/**
 * Per-user "I finished this book" flag.
 *
 * Progress lives per edition (ebook spine vs audiobook seconds). The flag is
 * on the book, so marking read wipes every edition this user has started.
 * Unmarking drops the badge only — wiped progress is not restored.
 */

export type SetBookReadResult =
  { ok: true; readAt: Date | null } | { ok: false; reason: "not_found" };

async function wipeEditionProgress(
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

/** Clears this user's ebook and audiobook progress without touching the read flag. */
export async function resetBookProgress(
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
    .execute((trx) => wipeEditionProgress(trx, opts.userId, opts.bookId));
  return { ok: true, readAt: null };
}

export async function setBookRead(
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
    await wipeEditionProgress(trx, opts.userId, opts.bookId);
    return saved.read_at;
  });

  return { ok: true, readAt };
}

export async function loadReadAtByBookId(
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
