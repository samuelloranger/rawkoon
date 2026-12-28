import { stat } from "node:fs/promises";
import { db } from "@rawkoon/api/db/kysely";

/** True when a movie or single episode already has a library file on disk. */
export async function targetHasFileOnDisk(target: {
  mediaId: number | null;
  episodeId: number | null;
}): Promise<boolean> {
  // A null media id means "no media": IS NULL.
  const files = await db
    .selectFrom("mediaFiles")
    .select("filePath")
    .where((eb) =>
      target.episodeId != null
        ? eb("episodeId", "=", target.episodeId)
        : eb.and([
            target.mediaId === null
              ? eb("mediaId", "is", null)
              : eb("mediaId", "=", target.mediaId),
            eb("episodeId", "is", null),
          ]),
    )
    .execute();
  for (const f of files) {
    try {
      await stat(f.filePath);
      return true;
    } catch {
      // Missing file: the import will treat this target as empty.
    }
  }
  return false;
}

/** The status a reopened movie or episode takes: a file on disk means it is still downloaded. */
export async function reopenedStatus(
  target: Parameters<typeof targetHasFileOnDisk>[0],
): Promise<"wanted" | "downloaded"> {
  return (await targetHasFileOnDisk(target)) ? "downloaded" : "wanted";
}
