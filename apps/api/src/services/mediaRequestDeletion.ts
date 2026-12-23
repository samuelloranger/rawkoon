import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";

/** Deletes a library title with its request, so the title can be requested again. */
export async function deleteLibraryMediaWithRequests(
  id: number,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.orm.public.MediaRequest.where({
      libraryMediaId: id,
    }).deleteAndCount();
    requireRow(
      await tx.orm.public.LibraryMedia.whereUnique({ id }).deleteFirst(),
    );
  });
}

/** Deletes a library book with its request, so the book can be requested again. */
export async function deleteLibraryBookWithRequests(id: number): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.orm.public.MediaRequest.where({
      libraryBookId: id,
    }).deleteAndCount();
    requireRow(
      await tx.orm.public.LibraryBook.whereUnique({ id }).deleteFirst(),
    );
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
  const req = await db.orm.public.MediaRequest.whereUnique({ id }).first();
  if (!req || (!isAdmin && req.requestedById !== userId)) {
    return { ok: false, reason: "not_found" };
  }
  if (!(DELETABLE_STATUSES as readonly string[]).includes(req.status)) {
    return { ok: false, reason: "not_deletable" };
  }
  // Conditional so an approval landing after the read isn't deleted.
  const count = await db.orm.public.MediaRequest.where({ id })
    .where((r) => r.status.in([...DELETABLE_STATUSES]))
    .deleteAndCount();
  if (count > 0) return { ok: true };
  const current = await db.orm.public.MediaRequest.whereUnique({ id }).first();
  return { ok: false, reason: current ? "not_deletable" : "not_found" };
}
