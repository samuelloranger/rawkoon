import { and, not, or } from "@prisma/orm-postgres/orm-client";
import { db } from "@rawkoon/api/db/client";
import { airingStateOf } from "@rawkoon/api/utils/medias/libraryAiring";

// The term is not escaped: Prisma 7 `contains` passed % and _ through as wildcards, and so does this.
const containsPattern = (q: string) => `%${q}%`;

export function searchUsers(q: string, limit: number, includeEmail: boolean) {
  const pattern = containsPattern(q);
  return db.orm.public.User.where((u) =>
    or(
      u.firstName.ilike(pattern),
      u.lastName.ilike(pattern),
      // Older accounts only carry `name`; it can hold the email, which members must not search.
      and(
        or(u.firstName.isNull(), u.firstName.eq("")),
        or(u.lastName.isNull(), u.lastName.eq("")),
        u.name.ilike(pattern),
        not(u.name.like("%@%")),
      ),
      ...(includeEmail ? [u.email.ilike(pattern)] : []),
    ),
  )
    .limit(limit)
    .select("id", "name", "firstName", "lastName", "email")
    .all();
}

export async function searchLibraryMedias(q: string, limit: number) {
  const rows = await db.orm.public.LibraryMedia.where((m) =>
    m.title.ilike(containsPattern(q)),
  )
    .limit(limit)
    .select("id", "title", "type", "year", "status", "tmdbStatus")
    .all();
  return rows.map(({ tmdbStatus, ...row }) => ({
    ...row,
    airing_state: airingStateOf({ type: row.type, tmdbStatus }),
  }));
}

/** Empty unless books are enabled, so a movies-only install skips the query. */
export async function searchLibraryBooks(q: string, limit: number) {
  const settings = await db.orm.public.AppSettings.whereUnique({ id: 1 })
    .select("booksEnabled")
    .first();
  if (settings?.booksEnabled !== true) return [];
  const rows = await db.orm.public.LibraryBook.where((b) =>
    b.title.ilike(containsPattern(q)),
  )
    .orderBy((b) => b.listTitle.asc())
    .limit(limit)
    .select("id", "title", "authors", "listYear")
    .all();
  return rows.map((b) => ({
    id: b.id,
    title: b.title,
    authors: b.authors,
    year: b.listYear,
  }));
}
