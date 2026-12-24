import { db } from "@rawkoon/api/db/kysely";
import { airingStateOf } from "@rawkoon/api/utils/medias/libraryAiring";

export async function searchUsers(
  q: string,
  limit: number,
  includeEmail: boolean,
) {
  const pattern = `%${q}%`;
  return db
    .selectFrom("users")
    .select([
      "id",
      "name",
      "first_name as firstName",
      "last_name as lastName",
      "email",
    ])
    .where((eb) =>
      eb.or([
        eb("first_name", "ilike", pattern),
        eb("last_name", "ilike", pattern),
        // Older accounts only carry `name`; it can hold the email, which members must not search.
        eb.and([
          eb.or([eb("first_name", "is", null), eb("first_name", "=", "")]),
          eb.or([eb("last_name", "is", null), eb("last_name", "=", "")]),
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
    .selectFrom("library_media")
    .select([
      "id",
      "title",
      "type",
      "year",
      "status",
      "tmdb_status as tmdbStatus",
    ])
    .where("title", "ilike", `%${q}%`)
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
    .selectFrom("app_settings")
    .select("books_enabled as booksEnabled")
    .where("id", "=", 1)
    .executeTakeFirst();
  if (settings?.booksEnabled !== true) return [];
  const rows = await db
    .selectFrom("library_books")
    .select(["id", "title", "authors", "list_year as listYear"])
    .where("title", "ilike", `%${q}%`)
    .orderBy("list_title", "asc")
    .limit(limit)
    .execute();
  return rows.map((b) => ({
    id: b.id,
    title: b.title,
    authors: b.authors,
    year: b.listYear,
  }));
}
