import { db } from "@rawkoon/api/db/client";
import { filesFailProfile } from "@rawkoon/api/services/upgradeDetection";
import type { QualityProfileScoreInput } from "@rawkoon/api/utils/medias/releaseScorer";

/** The file columns an upgrade decision reads. */
export const upgradeFileColumns = [
  "episodeId",
  "resolution",
  "source",
  "videoCodec",
  "hdrFormat",
  "sizeBytes",
  "languageTags",
  "releaseGroup",
] as const;

/** Downloaded episodes of a show whose files no longer meet the profile. */
export async function downloadedEpisodesFailingProfile(
  mediaId: number,
  profile: QualityProfileScoreInput,
): Promise<number[]> {
  const episodes = await db.orm.public.LibraryEpisode.where({
    mediaId,
    status: "downloaded",
  })
    .select("id")
    .all();
  if (episodes.length === 0) return [];

  const files = await db.orm.public.MediaFile.where((f) =>
    f.episodeId.in(episodes.map((ep) => ep.id)),
  )
    .select(...upgradeFileColumns)
    .all();
  const byEpisode = new Map<number, typeof files>();
  for (const f of files) {
    if (f.episodeId == null) continue;
    const bucket = byEpisode.get(f.episodeId) ?? [];
    bucket.push(f);
    byEpisode.set(f.episodeId, bucket);
  }

  return episodes
    .filter((ep) => filesFailProfile(byEpisode.get(ep.id) ?? [], profile))
    .map((ep) => ep.id);
}
