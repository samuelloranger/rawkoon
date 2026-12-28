import { db } from "@rawkoon/api/db/kysely";

/** Newest requests returned to the requests screen. */
export const REQUEST_LIST_LIMIT = 500;

/** A missing `requestedById` lists every requester's rows (admins); a set one narrows to that user. */
export async function listMediaRequests(where: { requestedById?: string }) {
  const rows = await db
    .selectFrom("mediaRequests")
    .innerJoin("users", "users.id", "mediaRequests.requestedById")
    .selectAll("mediaRequests")
    .select(["users.id as requesterId", "users.name as requesterName"])
    .$if(where.requestedById !== undefined, (q) =>
      q.where("mediaRequests.requestedById", "=", where.requestedById!),
    )
    .orderBy("mediaRequests.createdAt", "desc")
    .limit(REQUEST_LIST_LIMIT)
    .execute();
  return rows.map(({ requesterId, requesterName, ...row }) => ({
    ...row,
    requestedBy: { id: requesterId, name: requesterName },
  }));
}

export async function findTitleRequestState(
  tmdbId: number,
  type: "movie" | "show",
) {
  const [media, request] = await Promise.all([
    db
      .selectFrom("libraryMedia")
      .selectAll()
      .where("tmdbId", "=", tmdbId)
      .where("type", "=", type)
      .executeTakeFirst(),
    db
      .selectFrom("mediaRequests")
      .selectAll()
      .where("tmdbId", "=", tmdbId)
      .where("type", "=", type)
      .executeTakeFirst(),
  ]);
  return [media ?? null, request ?? null] as const;
}
