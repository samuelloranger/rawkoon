import { db } from "@rawkoon/api/db/kysely";
import { endUpgradeIfIdle } from "@rawkoon/api/services/library/endUpgradeIfIdle";
import { searchLibraryTarget } from "@rawkoon/api/services/searchLibraryTarget";
import type { LibraryTarget } from "@rawkoon/api/services/searchLibraryTarget";

export async function upgradeMediaSearch({
  mediaId,
  episodeId,
}: {
  mediaId: number;
  episodeId?: number | null;
}): Promise<void> {
  const media = await db
    .selectFrom("libraryMedia")
    .select([
      "title",
      "searchTitle",
      "originalTitle",
      "type",
      "qualityProfileId",
    ])
    .where("id", "=", mediaId)
    .executeTakeFirst();

  if (!media) {
    console.warn(`[upgradeMediaSearch] LibraryMedia ${mediaId} not found`);
    return;
  }

  // Year is deliberately not selected: upgrade searches never carried one.
  let target: LibraryTarget =
    media.type === "movie" ? { kind: "movie" } : { kind: "show" };

  if (episodeId != null) {
    const ep = await db
      .selectFrom("libraryEpisodes")
      .select(["season", "episode"])
      .where("id", "=", episodeId)
      .executeTakeFirst();

    if (!ep) {
      console.warn(
        `[upgradeMediaSearch] LibraryEpisode ${episodeId} not found`,
      );
      return;
    }

    target = {
      kind: "episode",
      episodeId,
      season: ep.season,
      episode: ep.episode,
    };
  }

  const { result } = await searchLibraryTarget(
    { ...media, id: mediaId },
    target,
    { trigger: "upgrade", isUpgrade: true, publish: false },
  );

  if (!result.grabbed) {
    console.warn(
      `[upgradeMediaSearch] No upgrade found for media ${mediaId}:`,
      result.reason,
    );
    await endUpgradeIfIdle({ mediaId, episodeId });
  }
}
