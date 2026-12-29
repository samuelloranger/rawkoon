import { db } from "@rawkoon/api/db/kysely";

export async function findLibraryMediaTmdbRef(id: number) {
  return (
    (await db
      .selectFrom("libraryMedia")
      .select(["tmdbId", "type"])
      .where("id", "=", id)
      .executeTakeFirst()) ?? null
  );
}
