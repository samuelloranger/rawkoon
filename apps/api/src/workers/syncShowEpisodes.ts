import { db } from "@rawkoon/api/db/kysely";
import { syncLibraryShowEpisodes } from "@rawkoon/api/services/libraryTmdbRefresh";

export async function syncShowEpisodes(): Promise<void> {
  const shows = await db
    .selectFrom("library_media")
    .select("id")
    .where("type", "=", "show")
    .execute();

  for (const s of shows) {
    try {
      await syncLibraryShowEpisodes(s.id);
    } catch (e) {
      console.warn(`[syncShowEpisodes] Failed for media ${s.id}:`, e);
    }
  }
}
