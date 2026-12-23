import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import { searchLibraryTarget } from "@rawkoon/api/services/searchLibraryTarget";
import type { LibraryTarget } from "@rawkoon/api/services/searchLibraryTarget";

export async function upgradeMediaSearch({
  mediaId,
  episodeId,
}: {
  mediaId: number;
  episodeId?: number | null;
}): Promise<void> {
  const media = await db.orm.public.LibraryMedia.whereUnique({ id: mediaId })
    .select("title", "searchTitle", "originalTitle", "type", "qualityProfileId")
    .first();

  if (!media) {
    console.warn(`[upgradeMediaSearch] LibraryMedia ${mediaId} not found`);
    return;
  }

  // Year is deliberately not selected: upgrade searches never carried one.
  let target: LibraryTarget =
    media.type === "movie" ? { kind: "movie" } : { kind: "show" };

  if (episodeId != null) {
    const ep = await db.orm.public.LibraryEpisode.whereUnique({ id: episodeId })
      .select("season", "episode")
      .first();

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

    if (episodeId != null) {
      requireRow(
        await db.orm.public.LibraryEpisode.whereUnique({
          id: episodeId,
        }).updateFirst({
          status: "downloaded",
        }),
      );
    } else {
      requireRow(
        await db.orm.public.LibraryMedia.whereUnique({
          id: mediaId,
        }).updateFirst({
          status: "downloaded",
        }),
      );
    }
  }
}
