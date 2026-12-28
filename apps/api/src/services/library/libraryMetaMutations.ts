import { db } from "@rawkoon/api/db/kysely";
import { camelRow, jsonb, toColumns } from "@rawkoon/api/db/rows";
import type { JsonObject } from "@rawkoon/api/db/types";
import { touch } from "@rawkoon/api/db/touch";
import { reopenedStatus } from "@rawkoon/api/services/library/targetHasFileOnDisk";
import { upgradeFileSelect } from "@rawkoon/api/services/upgradeTargets";

export type LibraryStatusValue =
  "wanted" | "downloading" | "downloaded" | "skipped";

/**
 * The item in camelCase with its profile, titles and files. No episodes on purpose:
 * their counts and sizes come from the trigger-maintained columns of library_media.
 */
export async function findLibraryMediaInclude(id: number) {
  const row = await db
    .selectFrom("library_media")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row) return null;
  const [profile, titles, files] = await Promise.all([
    row.quality_profile_id == null
      ? undefined
      : db
          .selectFrom("quality_profiles")
          .select(["id", "name"])
          .where("id", "=", row.quality_profile_id)
          .executeTakeFirst(),
    db
      .selectFrom("library_media_titles")
      .select(["language", "title"])
      .where("media_id", "=", id)
      .execute(),
    db
      .selectFrom("media_files")
      .select([
        "size_bytes as sizeBytes",
        "resolution",
        "video_codec as videoCodec",
        "hdr_format as hdrFormat",
        "audio_format as audioFormat",
        "duration_secs as durationSecs",
        "language_tags as languageTags",
      ])
      .where("media_id", "=", id)
      .execute(),
  ]);
  return {
    ...camelRow(row),
    qualityProfile: profile ?? null,
    titles,
    files,
  };
}

/** The item after an update; a missing row throws. */
async function reloadLibraryMedia(id: number) {
  const item = await findLibraryMediaInclude(id);
  if (!item) throw new Error(`library_media ${id} is missing after an update`);
  return item;
}

export async function updateLibraryStatus(
  id: number,
  status: LibraryStatusValue,
) {
  const next =
    status === "wanted"
      ? await reopenedStatus({ mediaId: id, episodeId: null })
      : status;
  await touch(db, "library_media")
    .set(
      toColumns({
        status: next,
        ...(status === "wanted" ? { searchAttempts: 0 } : {}),
      }),
    )
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return reloadLibraryMedia(id);
}

export async function updateLibraryMonitored(id: number, monitored: boolean) {
  await touch(db, "library_media")
    .set(toColumns({ monitored }))
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return reloadLibraryMedia(id);
}

export async function findLibraryMedia(id: number) {
  const row = await db
    .selectFrom("library_media")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? camelRow(row) : null;
}

export async function updateLibraryQualityProfile(
  id: number,
  qualityProfileId: number | null,
) {
  await touch(db, "library_media")
    .set(toColumns({ qualityProfileId }))
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return reloadLibraryMedia(id);
}

export function listMovieFilesForUpgradeCheck(mediaId: number) {
  return db
    .selectFrom("media_files")
    .select(upgradeFileSelect)
    .where("media_id", "=", mediaId)
    .where("episode_id", "is", null)
    .execute();
}

export async function findLibraryMediaForSearchTitle(id: number) {
  return (
    (await db
      .selectFrom("library_media")
      .select(["id", "tmdb_id as tmdbId", "type", "title"])
      .where("id", "=", id)
      .executeTakeFirst()) ?? null
  );
}

export async function updateLibrarySearchTitle(
  id: number,
  searchTitle: string,
  searchTitleLanguage: string,
) {
  await touch(db, "library_media")
    .set(toColumns({ searchTitle, searchTitleLanguage }))
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return reloadLibraryMedia(id);
}

export async function setSeasonMonitored(
  mediaId: number,
  season: number,
  monitored: boolean,
): Promise<number> {
  const result = await db
    .updateTable("library_episodes")
    .set({ monitored })
    .where("media_id", "=", mediaId)
    .where("season", "=", season)
    .executeTakeFirstOrThrow();
  return Number(result.numUpdatedRows);
}

export async function setEpisodeMonitored(
  mediaId: number,
  episodeId: number,
  monitored: boolean,
) {
  return camelRow(
    await db
      .updateTable("library_episodes")
      .set({ monitored })
      .where("id", "=", episodeId)
      .where("media_id", "=", mediaId)
      .returningAll()
      .executeTakeFirstOrThrow(),
  );
}

export async function setEpisodeStatus(
  mediaId: number,
  episodeId: number,
  status: LibraryStatusValue,
) {
  const next =
    status === "wanted" ? await reopenedStatus({ mediaId, episodeId }) : status;
  return camelRow(
    await db
      .updateTable("library_episodes")
      .set({
        status: next,
        ...(status === "wanted" ? { search_attempts: 0 } : {}),
      })
      .where("id", "=", episodeId)
      .where("media_id", "=", mediaId)
      .returningAll()
      .executeTakeFirstOrThrow(),
  );
}

export async function findLibraryOverrides(id: number) {
  return (
    (await db
      .selectFrom("library_media")
      .select("overrides")
      .where("id", "=", id)
      .executeTakeFirst()) ?? null
  );
}

export async function updateLibraryOverrides(
  id: number,
  overrides: Record<string, unknown>,
) {
  await touch(db, "library_media")
    .set({ overrides: jsonb(overrides as JsonObject) })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return reloadLibraryMedia(id);
}

export async function qualityProfileExists(id: number): Promise<boolean> {
  const row = await db
    .selectFrom("quality_profiles")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  return row != null;
}
