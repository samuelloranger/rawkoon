import { db } from "@rawkoon/api/db/kysely";

export async function findLibraryMediaTmdbRef(id: number) {
  return (
    (await db
      .selectFrom("library_media")
      .select(["tmdb_id as tmdbId", "type"])
      .where("id", "=", id)
      .executeTakeFirst()) ?? null
  );
}
