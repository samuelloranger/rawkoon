import { resolve } from "node:path";
import { db } from "@rawkoon/api/db/kysely";
import { detachSubtitleSidecars } from "@rawkoon/api/services/library/renameSidecars";

/** Set aside sidecars already beside a single-file upgrade's destination before replacing it. */
export async function detachSingleUpgradeTarget({
  mediaId,
  episodeId,
  destinationPath,
}: {
  mediaId: number;
  episodeId: number | null;
  destinationPath: string;
}): Promise<void> {
  try {
    const oldRows = await db
      .selectFrom("mediaFiles")
      .select("filePath")
      .where((eb) =>
        episodeId != null
          ? eb("episodeId", "=", episodeId)
          : eb.and([eb("mediaId", "=", mediaId), eb("episodeId", "is", null)]),
      )
      .execute();
    await detachSubtitleSidecars({
      videoPath: resolve(destinationPath),
      ignorePaths: oldRows.map((row) => resolve(row.filePath)),
    });
  } catch (e) {
    console.warn("[postProcess/upgrade] Could not set aside old subtitles:", e);
  }
}
