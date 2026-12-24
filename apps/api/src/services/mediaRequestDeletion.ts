import { db } from "@rawkoon/api/db/kysely";

/** Deletes a library title with its request, so the title can be requested again. */
export async function deleteLibraryMediaWithRequests(
  id: number,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom("media_requests")
      .where("library_media_id", "=", id)
      .execute();
    await trx
      .deleteFrom("library_media")
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  });
}

/** Deletes a library book with its request, so the book can be requested again. */
export async function deleteLibraryBookWithRequests(id: number): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom("media_requests")
      .where("library_book_id", "=", id)
      .execute();
    await trx
      .deleteFrom("library_books")
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  });
}

const DELETABLE_STATUSES = ["pending", "denied"] as const;

/** Deletes a pending or denied request; to a non-admin, someone else's reads as not found. */
export async function deleteRequest(
  id: number,
  userId: string,
  isAdmin: boolean,
): Promise<
  { ok: true } | { ok: false; reason: "not_found" | "not_deletable" }
> {
  const req = await db
    .selectFrom("media_requests")
    .select(["requested_by_id as requestedById", "status"])
    .where("id", "=", id)
    .executeTakeFirst();
  if (!req || (!isAdmin && req.requestedById !== userId)) {
    return { ok: false, reason: "not_found" };
  }
  if (!(DELETABLE_STATUSES as readonly string[]).includes(req.status)) {
    return { ok: false, reason: "not_deletable" };
  }
  // Conditional so an approval landing after the read isn't deleted.
  const { numDeletedRows } = await db
    .deleteFrom("media_requests")
    .where("id", "=", id)
    .where("status", "in", [...DELETABLE_STATUSES])
    .executeTakeFirstOrThrow();
  if (Number(numDeletedRows) > 0) return { ok: true };
  const current = await db
    .selectFrom("media_requests")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  return { ok: false, reason: current ? "not_deletable" : "not_found" };
}
