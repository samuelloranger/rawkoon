import { db } from "@rawkoon/api/db/client";
import { syncLibraryShowEpisodes } from "@rawkoon/api/services/libraryTmdbRefresh";

export async function syncShowEpisodes(): Promise<void> {
  const shows = await db.orm.public.LibraryMedia.where({ type: "show" })
    .select("id")
    .all();

  for (const s of shows) {
    try {
      await syncLibraryShowEpisodes(s.id);
    } catch (e) {
      console.warn(`[syncShowEpisodes] Failed for media ${s.id}:`, e);
    }
  }
}
