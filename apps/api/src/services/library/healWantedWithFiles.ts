import { db } from "@rawkoon/api/db/client";
import { targetHasFileOnDisk } from "@rawkoon/api/services/library/targetHasFileOnDisk";

const BATCH = 200;

/** Movies and episodes left "wanted" while a library file is actually on disk go back to downloaded. */
export async function healWantedWithFiles(): Promise<number> {
  const [movies, episodes] = await Promise.all([
    db.orm.public.LibraryMedia.where({ status: "wanted", type: "movie" })
      .where((m) => m.files.some())
      .select("id")
      .limit(BATCH)
      .all(),
    db.orm.public.LibraryEpisode.where({ status: "wanted" })
      .where((e) => e.files.some())
      .select("id", "mediaId")
      .limit(BATCH)
      .all(),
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
  const data = { status: "downloaded" };
  const [m, e] = await Promise.all([
    db.orm.public.LibraryMedia.where((r) => r.id.in(movieHits.map((h) => h.id)))
      .where({ status: "wanted" })
      .updateAndCount(data),
    db.orm.public.LibraryEpisode.where((r) =>
      r.id.in(episodeHits.map((h) => h.id)),
    )
      .where({ status: "wanted" })
      .updateAndCount(data),
  ]);
  return m + e;
}
