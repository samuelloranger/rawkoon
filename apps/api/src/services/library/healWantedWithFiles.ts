import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { targetHasFileOnDisk } from "@rawkoon/api/services/library/targetHasFileOnDisk";

const BATCH = 200;

/** Movies and episodes left "wanted" while a library file is actually on disk go back to downloaded. */
export async function healWantedWithFiles(): Promise<number> {
  const [movies, episodes] = await Promise.all([
    db
      .selectFrom("library_media as m")
      .select("m.id")
      .where("m.status", "=", "wanted")
      .where("m.type", "=", "movie")
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("media_files as f")
            .select("f.id")
            .whereRef("f.media_id", "=", "m.id"),
        ),
      )
      .limit(BATCH)
      .execute(),
    db
      .selectFrom("library_episodes as e")
      .select(["e.id", "e.media_id as mediaId"])
      .where("e.status", "=", "wanted")
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("media_files as f")
            .select("f.id")
            .whereRef("f.episode_id", "=", "e.id"),
        ),
      )
      .limit(BATCH)
      .execute(),
  ]);
  // A stale row for a deleted file must not flip the item back and stop searches.
  const onDisk = async <T>(
    rows: T[],
    target: (row: T) => { mediaId: number; episodeId: number | null },
  ) => {
    const flags = await Promise.all(
      rows.map((row) => targetHasFileOnDisk(target(row))),
    );
    return rows.filter((_, i) => flags[i]);
  };
  const [movieHits, episodeHits] = await Promise.all([
    onDisk(movies, (m) => ({ mediaId: m.id, episodeId: null })),
    onDisk(episodes, (e) => ({ mediaId: e.mediaId, episodeId: e.id })),
  ]);
  const [m, e] = await Promise.all([
    touch(db, "library_media")
      .set({ status: "downloaded" })
      .where(
        "id",
        "in",
        movieHits.map((r) => r.id),
      )
      .where("status", "=", "wanted")
      .executeTakeFirstOrThrow(),
    db
      .updateTable("library_episodes")
      .set({ status: "downloaded" })
      .where(
        "id",
        "in",
        episodeHits.map((r) => r.id),
      )
      .where("status", "=", "wanted")
      .executeTakeFirstOrThrow(),
  ]);
  return Number(m.numUpdatedRows) + Number(e.numUpdatedRows);
}
