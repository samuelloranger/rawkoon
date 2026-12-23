import { db } from "@rawkoon/api/db/client";

export async function findLibraryMediaTmdbRef(id: number) {
  return db.orm.public.LibraryMedia.whereUnique({ id })
    .select("tmdbId", "type")
    .first();
}
