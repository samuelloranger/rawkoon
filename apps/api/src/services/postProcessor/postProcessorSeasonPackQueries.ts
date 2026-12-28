import { db } from "@rawkoon/api/db/kysely";

export async function loadMediaEpisodes(mediaId: number) {
  const rows = await db
    .selectFrom("libraryEpisodes")
    .selectAll()
    .where("mediaId", "=", mediaId)
    .execute();
  return rows;
}

/** Files of a media item that belong to an episode, as the show-level pack check reads them. */
export function loadMediaFilesWithEpisode(mediaId: number) {
  return db
    .selectFrom("mediaFiles")
    .select(["episodeId", "filePath"])
    .where("mediaId", "=", mediaId)
    .where("episodeId", "is not", null)
    .execute();
}

export function markEpisodesDownloaded(ids: number[]) {
  return db
    .updateTable("libraryEpisodes")
    .set({ status: "downloaded" })
    .where("id", "in", ids)
    .where("status", "<>", "downloaded")
    .execute();
}

export function findFileOwnerEpisode(filePath: string) {
  return db
    .selectFrom("mediaFiles")
    .select("episodeId")
    .where("filePath", "=", filePath)
    .limit(1)
    .executeTakeFirst();
}

/** Marks one pack episode downloaded; throws when the episode row is gone. */
export function markEpisodeImported(id: number) {
  return db
    .updateTable("libraryEpisodes")
    .set({ status: "downloaded", downloadedAt: new Date() })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
}
