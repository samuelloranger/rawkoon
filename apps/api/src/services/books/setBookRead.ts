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
    .selectFrom("bookEditions")
    .select("id")
    .where("bookId", "=", bookId)
    .execute();
  const editionIds = editions.map((e) => e.id);
  if (editionIds.length === 0) return;
  await client
    .deleteFrom("bookListeningProgress")
    .where("userId", "=", userId)
    .where("editionId", "in", editionIds)
    .execute();
  await client
    .deleteFrom("bookReadingProgress")
    .where("userId", "=", userId)
    .where("editionId", "in", editionIds)
    .execute();
}

/** Clears this user's ebook and audiobook progress without touching the read flag. */
export async function resetBookProgress(
  client: Kysely<DB>,
  opts: { userId: string; bookId: number },
): Promise<SetBookReadResult> {
  const book = await client
    .selectFrom("libraryBooks")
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
    .selectFrom("libraryBooks")
    .select("id")
    .where("id", "=", opts.bookId)
    .executeTakeFirst();
  if (!book) return { ok: false, reason: "not_found" };

  if (!opts.read) {
    await client.transaction().execute(async (trx) => {
      await trx
        .deleteFrom("bookReadStates")
        .where("userId", "=", opts.userId)
        .where("bookId", "=", opts.bookId)
        .execute();
    });
    return { ok: true, readAt: null };
  }

  const now = new Date();
  const readAt = await client.transaction().execute(async (trx) => {
    const saved = await trx
      .insertInto("bookReadStates")
      .values({ userId: opts.userId, bookId: opts.bookId, readAt: now })
      .onConflict((oc) =>
        oc.columns(["userId", "bookId"]).doUpdateSet({ readAt: now }),
      )
      .returning("readAt")
      .executeTakeFirstOrThrow();
    await wipeEditionProgress(trx, opts.userId, opts.bookId);
    return saved.readAt;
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
    .selectFrom("bookReadStates")
    .select(["bookId", "readAt"])
    .where("userId", "=", userId)
    .where("bookId", "in", bookIds)
    .execute();
  return new Map(rows.map((r) => [r.bookId, r.readAt]));
}
