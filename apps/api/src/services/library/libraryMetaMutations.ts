import { db } from "@rawkoon/api/db/kysely";
import { jsonb } from "@rawkoon/api/db/rows";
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
    .selectFrom("libraryMedia")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row) return null;
  const [profile, titles, files] = await Promise.all([
    row.qualityProfileId == null
      ? undefined
      : db
          .selectFrom("qualityProfiles")
          .select(["id", "name"])
          .where("id", "=", row.qualityProfileId)
          .executeTakeFirst(),
    db
      .selectFrom("libraryMediaTitles")
      .select(["language", "title"])
      .where("mediaId", "=", id)
      .execute(),
    db
      .selectFrom("mediaFiles")
      .select([
        "sizeBytes",
        "resolution",
        "videoCodec",
        "hdrFormat",
        "audioFormat",
        "durationSecs",
        "languageTags",
      ])
      .where("mediaId", "=", id)
      .execute(),
  ]);
  return {
    ...row,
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
  await touch(db, "libraryMedia")
    .set({
      status: next,
      ...(status === "wanted" ? { searchAttempts: 0 } : {}),
    })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return reloadLibraryMedia(id);
}

export async function updateLibraryMonitored(id: number, monitored: boolean) {
  await touch(db, "libraryMedia")
    .set({ monitored })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return reloadLibraryMedia(id);
}

export async function findLibraryMedia(id: number) {
  const row = await db
    .selectFrom("libraryMedia")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ?? null;
}

export async function updateLibraryQualityProfile(
  id: number,
  qualityProfileId: number | null,
) {
  await touch(db, "libraryMedia")
    .set({ qualityProfileId })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return reloadLibraryMedia(id);
}

export function listMovieFilesForUpgradeCheck(mediaId: number) {
  return db
    .selectFrom("mediaFiles")
    .select(upgradeFileSelect)
    .where("mediaId", "=", mediaId)
    .where("episodeId", "is", null)
    .execute();
}

export async function findLibraryMediaForSearchTitle(id: number) {
  return (
    (await db
      .selectFrom("libraryMedia")
      .select(["id", "tmdbId", "type", "title"])
      .where("id", "=", id)
      .executeTakeFirst()) ?? null
  );
}

export async function updateLibrarySearchTitle(
  id: number,
  searchTitle: string,
  searchTitleLanguage: string,
) {
  await touch(db, "libraryMedia")
    .set({ searchTitle, searchTitleLanguage })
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
    .updateTable("libraryEpisodes")
    .set({ monitored })
    .where("mediaId", "=", mediaId)
    .where("season", "=", season)
    .executeTakeFirstOrThrow();
  return Number(result.numUpdatedRows);
}

export async function setEpisodeMonitored(
  mediaId: number,
  episodeId: number,
  monitored: boolean,
) {
  return await db
    .updateTable("libraryEpisodes")
    .set({ monitored })
    .where("id", "=", episodeId)
    .where("mediaId", "=", mediaId)
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function setEpisodeStatus(
  mediaId: number,
  episodeId: number,
  status: LibraryStatusValue,
) {
  const next =
    status === "wanted" ? await reopenedStatus({ mediaId, episodeId }) : status;
  return await db
    .updateTable("libraryEpisodes")
    .set({
      status: next,
      ...(status === "wanted" ? { searchAttempts: 0 } : {}),
    })
    .where("id", "=", episodeId)
    .where("mediaId", "=", mediaId)
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function findLibraryOverrides(id: number) {
  return (
    (await db
      .selectFrom("libraryMedia")
      .select("overrides")
      .where("id", "=", id)
      .executeTakeFirst()) ?? null
  );
}

export async function updateLibraryOverrides(
  id: number,
  overrides: Record<string, unknown>,
) {
  await touch(db, "libraryMedia")
    .set({ overrides: jsonb(overrides as JsonObject) })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return reloadLibraryMedia(id);
}

export async function qualityProfileExists(id: number): Promise<boolean> {
  const row = await db
    .selectFrom("qualityProfiles")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  return row != null;
}
