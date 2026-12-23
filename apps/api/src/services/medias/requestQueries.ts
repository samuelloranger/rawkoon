import { optionalFilters } from "@prisma/orm-postgres/orm-client";
import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";

/** Newest requests returned to the requests screen. */
export const REQUEST_LIST_LIMIT = 500;

export async function listMediaRequests(where: { requestedById?: string }) {
  const rows = await db.orm.public.MediaRequest.with(
    optionalFilters({ requestedById: where.requestedById }),
  )
    .include("requestedBy", (u) => u.select("id", "name"))
    .orderBy((r) => r.createdAt.desc())
    .limit(REQUEST_LIST_LIMIT)
    .all();
  return rows.map((r) => ({ ...r, requestedBy: requireRow(r.requestedBy) }));
}

export function findTitleRequestState(tmdbId: number, type: "movie" | "show") {
  return Promise.all([
    db.orm.public.LibraryMedia.where({ tmdbId, type }).first(),
    db.orm.public.MediaRequest.where({ tmdbId, type }).first(),
  ]);
}
