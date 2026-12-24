import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";

/** Newest requests returned to the requests screen. */
export const REQUEST_LIST_LIMIT = 500;

/** A missing `requestedById` lists every requester's rows (admins); a set one narrows to that user. */
export async function listMediaRequests(where: { requestedById?: string }) {
  const rows = await db
    .selectFrom("media_requests")
    .innerJoin("users", "users.id", "media_requests.requested_by_id")
    .selectAll("media_requests")
    .select(["users.id as requesterId", "users.name as requesterName"])
    .$if(where.requestedById !== undefined, (q) =>
      q.where("media_requests.requested_by_id", "=", where.requestedById!),
    )
    .orderBy("media_requests.created_at", "desc")
    .limit(REQUEST_LIST_LIMIT)
    .execute();
  return rows.map(({ requesterId, requesterName, ...row }) => ({
    ...camelRow(row),
    requestedBy: { id: requesterId, name: requesterName },
  }));
}

export async function findTitleRequestState(
  tmdbId: number,
  type: "movie" | "show",
) {
  const [media, request] = await Promise.all([
    db
      .selectFrom("library_media")
      .selectAll()
      .where("tmdb_id", "=", tmdbId)
      .where("type", "=", type)
      .executeTakeFirst(),
    db
      .selectFrom("media_requests")
      .selectAll()
      .where("tmdb_id", "=", tmdbId)
      .where("type", "=", type)
      .executeTakeFirst(),
  ]);
  return [
    media ? camelRow(media) : null,
    request ? camelRow(request) : null,
  ] as const;
}
