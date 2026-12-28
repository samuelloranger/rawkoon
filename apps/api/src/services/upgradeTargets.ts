import { db } from "@rawkoon/api/db/kysely";
import { filesFailProfile } from "@rawkoon/api/services/upgradeDetection";
import type { QualityProfileScoreInput } from "@rawkoon/api/utils/medias/releaseScorer";

export const upgradeFileSelect = [
  "mediaFiles.episodeId",
  "mediaFiles.resolution",
  "mediaFiles.source",
  "mediaFiles.videoCodec",
  "mediaFiles.hdrFormat",
  "mediaFiles.sizeBytes",
  "mediaFiles.languageTags",
  "mediaFiles.releaseGroup",
] as const;

/** Downloaded episodes of a show whose files no longer meet the profile. */
export async function downloadedEpisodesFailingProfile(
  mediaId: number,
  profile: QualityProfileScoreInput,
): Promise<number[]> {
  const episodes = await db
    .selectFrom("libraryEpisodes")
    .select("id")
    .where("mediaId", "=", mediaId)
    .where("status", "=", "downloaded")
    .execute();
  if (episodes.length === 0) return [];

  const files = await db
    .selectFrom("mediaFiles")
    .select(upgradeFileSelect)
    .where(
      "episodeId",
      "in",
      episodes.map((ep) => ep.id),
    )
    .execute();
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
