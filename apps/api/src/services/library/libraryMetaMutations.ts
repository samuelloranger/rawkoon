import { db } from "@rawkoon/api/db/client";
import type { Json } from "@rawkoon/api/db/types";
import { requireRow } from "@rawkoon/api/db/errors";
import { airDateToDate } from "@rawkoon/api/services/library/airDate";
import { includeLibraryMedia } from "@rawkoon/api/services/library/libraryListBuilders";
import { reopenedStatus } from "@rawkoon/api/services/library/targetHasFileOnDisk";

export type LibraryStatusValue =
  "wanted" | "downloading" | "downloaded" | "skipped";

export async function updateLibraryStatus(
  id: number,
  status: LibraryStatusValue,
) {
  const next =
    status === "wanted"
      ? await reopenedStatus({ mediaId: id, episodeId: null })
      : status;
  return requireRow(
    await includeLibraryMedia(
      db.orm.public.LibraryMedia.whereUnique({ id }),
    ).updateFirst({
      status: next,
      ...(status === "wanted" ? { searchAttempts: 0 } : {}),
    }),
  );
}

export async function updateLibraryMonitored(id: number, monitored: boolean) {
  return requireRow(
    await includeLibraryMedia(
      db.orm.public.LibraryMedia.whereUnique({ id }),
    ).updateFirst({
      monitored,
    }),
  );
}

export function findLibraryMedia(id: number) {
  return db.orm.public.LibraryMedia.whereUnique({ id }).first();
}

export async function updateLibraryQualityProfile(
  id: number,
  qualityProfileId: number | null,
) {
  return requireRow(
    await includeLibraryMedia(
      db.orm.public.LibraryMedia.whereUnique({ id }),
    ).updateFirst({
      qualityProfileId,
    }),
  );
}

// The columns of upgradeFileSelect in services/upgradeTargets.
export function listMovieFilesForUpgradeCheck(mediaId: number) {
  return db.orm.public.MediaFile.where({ mediaId })
    .where((f) => f.episodeId.isNull())
    .select(
      "episodeId",
      "resolution",
      "source",
      "videoCodec",
      "hdrFormat",
      "sizeBytes",
      "languageTags",
      "releaseGroup",
    )
    .all();
}

export function findLibraryMediaForSearchTitle(id: number) {
  return db.orm.public.LibraryMedia.whereUnique({ id })
    .select("id", "tmdbId", "type", "title")
    .first();
}

export async function updateLibrarySearchTitle(
  id: number,
  searchTitle: string,
  searchTitleLanguage: string,
) {
  return requireRow(
    await includeLibraryMedia(
      db.orm.public.LibraryMedia.whereUnique({ id }),
    ).updateFirst({
      searchTitle,
      searchTitleLanguage,
    }),
  );
}

export async function setSeasonMonitored(
  mediaId: number,
  season: number,
  monitored: boolean,
): Promise<number> {
  return db.orm.public.LibraryEpisode.where({ mediaId, season }).updateAndCount(
    {
      monitored,
    },
  );
}

export async function setEpisodeMonitored(
  mediaId: number,
  episodeId: number,
  monitored: boolean,
) {
  const row = requireRow(
    await db.orm.public.LibraryEpisode.where({
      id: episodeId,
      mediaId,
    }).updateFirst({
      monitored,
    }),
  );
  return { ...row, airDate: airDateToDate(row.airDate) };
}

export async function setEpisodeStatus(
  mediaId: number,
  episodeId: number,
  status: LibraryStatusValue,
) {
  const next =
    status === "wanted" ? await reopenedStatus({ mediaId, episodeId }) : status;
  const row = requireRow(
    await db.orm.public.LibraryEpisode.where({
      id: episodeId,
      mediaId,
    }).updateFirst({
      status: next,
      ...(status === "wanted" ? { searchAttempts: 0 } : {}),
    }),
  );
  return { ...row, airDate: airDateToDate(row.airDate) };
}

export function findLibraryOverrides(id: number) {
  return db.orm.public.LibraryMedia.whereUnique({ id })
    .select("overrides")
    .first();
}

export async function updateLibraryOverrides(
  id: number,
  overrides: Record<string, unknown>,
) {
  return requireRow(
    await includeLibraryMedia(
      db.orm.public.LibraryMedia.whereUnique({ id }),
    ).updateFirst({
      overrides: overrides as Json,
    }),
  );
}

export async function qualityProfileExists(id: number): Promise<boolean> {
  const row = await db.orm.public.QualityProfile.whereUnique({ id })
    .select("id")
    .first();
  return row != null;
}
