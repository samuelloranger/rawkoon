import { db } from "@rawkoon/api/db/kysely";
import { airingStateOf } from "@rawkoon/api/utils/medias/libraryAiring";
import { containsLikePattern } from "@rawkoon/api/utils/likePattern";

export async function searchUsers(
  q: string,
  limit: number,
  includeEmail: boolean,
) {
  const pattern = containsLikePattern(q) ?? "%%";
  return db
    .selectFrom("users")
    .select(["id", "name", "firstName", "lastName", "email"])
    .where((eb) =>
      eb.or([
        eb("firstName", "ilike", pattern),
        eb("lastName", "ilike", pattern),
        // Older accounts only carry `name`; it can hold the email, which members must not search.
        eb.and([
          eb.or([eb("firstName", "is", null), eb("firstName", "=", "")]),
          eb.or([eb("lastName", "is", null), eb("lastName", "=", "")]),
          eb("name", "ilike", pattern),
          eb.not(eb("name", "ilike", "%@%")),
        ]),
        ...(includeEmail ? [eb("email", "ilike", pattern)] : []),
      ]),
    )
    .orderBy("id", "asc")
    .limit(limit)
    .execute();
}

export async function searchLibraryMedias(q: string, limit: number) {
  const rows = await db
    .selectFrom("libraryMedia")
    .select(["id", "title", "type", "year", "status", "tmdbStatus"])
    .where("title", "ilike", containsLikePattern(q) ?? "%%")
    .orderBy("id", "asc")
    .limit(limit)
    .execute();
  return rows.map(({ tmdbStatus, ...row }) => ({
    ...row,
    airing_state: airingStateOf({ type: row.type, tmdbStatus }),
  }));
}

/** Empty unless books are enabled, so a movies-only install skips the query. */
export async function searchLibraryBooks(q: string, limit: number) {
  const settings = await db
    .selectFrom("appSettings")
    .select("booksEnabled")
    .where("id", "=", 1)
    .executeTakeFirst();
  if (settings?.booksEnabled !== true) return [];
  const rows = await db
    .selectFrom("libraryBooks")
    .select(["id", "title", "authors", "listYear"])
    .where("title", "ilike", containsLikePattern(q) ?? "%%")
    .orderBy("listTitle", "asc")
    .limit(limit)
    .execute();
  return rows.map((b) => ({
    id: b.id,
    title: b.title,
    authors: b.authors,
    year: b.listYear,
  }));
}
