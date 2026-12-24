import { db } from "@rawkoon/api/db/kysely";
import { filesFailProfile } from "@rawkoon/api/services/upgradeDetection";
import type { QualityProfileScoreInput } from "@rawkoon/api/utils/medias/releaseScorer";

export const upgradeFileSelect = [
  "media_files.episode_id as episodeId",
  "media_files.resolution",
  "media_files.source",
  "media_files.video_codec as videoCodec",
  "media_files.hdr_format as hdrFormat",
  "media_files.size_bytes as sizeBytes",
  "media_files.language_tags as languageTags",
  "media_files.release_group as releaseGroup",
] as const;

/** Downloaded episodes of a show whose files no longer meet the profile. */
export async function downloadedEpisodesFailingProfile(
  mediaId: number,
  profile: QualityProfileScoreInput,
): Promise<number[]> {
  const episodes = await db
    .selectFrom("library_episodes")
    .select("id")
    .where("media_id", "=", mediaId)
    .where("status", "=", "downloaded")
    .execute();
  if (episodes.length === 0) return [];

  const files = await db
    .selectFrom("media_files")
    .select(upgradeFileSelect)
    .where(
      "episode_id",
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
