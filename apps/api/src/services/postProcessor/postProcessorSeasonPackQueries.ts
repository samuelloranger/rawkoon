import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";

export async function loadMediaEpisodes(mediaId: number) {
  const rows = await db
    .selectFrom("library_episodes")
    .selectAll()
    .where("media_id", "=", mediaId)
    .execute();
  return rows.map((row) => camelRow(row));
}

/** Files of a media item that belong to an episode, as the show-level pack check reads them. */
export function loadMediaFilesWithEpisode(mediaId: number) {
  return db
    .selectFrom("media_files")
    .select(["episode_id as episodeId", "file_path as filePath"])
    .where("media_id", "=", mediaId)
    .where("episode_id", "is not", null)
    .execute();
}

export function markEpisodesDownloaded(ids: number[]) {
  return db
    .updateTable("library_episodes")
    .set({ status: "downloaded" })
    .where("id", "in", ids)
    .where("status", "<>", "downloaded")
    .execute();
}

export function findFileOwnerEpisode(filePath: string) {
  return db
    .selectFrom("media_files")
    .select("episode_id as episodeId")
    .where("file_path", "=", filePath)
    .limit(1)
    .executeTakeFirst();
}

/** Marks one pack episode downloaded; throws when the episode row is gone. */
export function markEpisodeImported(id: number) {
  return db
    .updateTable("library_episodes")
    .set({ status: "downloaded", downloaded_at: new Date() })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
}
