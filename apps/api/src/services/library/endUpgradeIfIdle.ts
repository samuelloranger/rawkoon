import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";

/**
 * Puts a movie, show or episode left `upgrading` back to `downloaded`, unless a
 * download for it is still in flight. One statement, so a grab can't slip
 * between the check and the write.
 */
export async function endUpgradeIfIdle(target: {
  mediaId: number;
  episodeId?: number | null;
}): Promise<void> {
  const { mediaId, episodeId } = target;
  if (episodeId != null) {
    await db
      .updateTable("libraryEpisodes")
      .set({ status: "downloaded" })
      .where("id", "=", episodeId)
      .where("status", "=", "upgrading")
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("downloadHistory as d")
              .select("d.id")
              .where("d.episodeId", "=", episodeId)
              .where("d.failed", "=", false)
              .where("d.completedAt", "is", null),
          ),
        ),
      )
      .execute();
    return;
  }
  await touch(db, "libraryMedia")
    .set({ status: "downloaded" })
    .where("id", "=", mediaId)
    .where("status", "=", "upgrading")
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("downloadHistory as d")
            .select("d.id")
            .where("d.mediaId", "=", mediaId)
            .where("d.episodeId", "is", null)
            .where("d.failed", "=", false)
            .where("d.completedAt", "is", null),
        ),
      ),
    )
    .execute();
}
