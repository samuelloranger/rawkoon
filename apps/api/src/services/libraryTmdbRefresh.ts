import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import { TMDB_LANGUAGE_LIBRARY_PERSISTENCE } from "@rawkoon/api/utils/medias/tmdbFetcherTypes";
import {
  getLibraryTmdbApiKey,
  pickDigitalRelease,
  tmdbApiFetch,
  upsertLibraryShowEpisodesFromTmdb,
} from "@rawkoon/api/utils/medias/libraryHelpers";
import { getGlobalTmdbRegion } from "@rawkoon/api/utils/medias/tmdbRegion";

/** Fetch TMDB digital release and persist on library row. Returns new value (or null). */
export async function refreshLibraryMovieDigitalDate(
  mediaId: number,
): Promise<Date | null> {
  const key = await getLibraryTmdbApiKey();
  if (!key) return null;

  const m = await db.orm.public.LibraryMedia.whereUnique({
    id: mediaId,
  }).first();
  if (!m || m.type !== "movie") return null;
  const region = await getGlobalTmdbRegion();

  const releaseDatesData = await tmdbApiFetch<{
    results: Array<{
      iso_3166_1: string;
      release_dates: Array<{ type: number; release_date: string }>;
    }>;
  }>(`movie/${m.tmdbId}/release_dates`, key, {
    language: TMDB_LANGUAGE_LIBRARY_PERSISTENCE,
  });

  const picked = pickDigitalRelease(releaseDatesData.results, region);
  requireRow(
    await db.orm.public.LibraryMedia.whereUnique({ id: mediaId }).updateFirst({
      digitalReleaseDate: picked,
      digitalReleaseCheckedAt: new Date(),
    }),
  );
  return picked;
}

/** Re-sync season/episode list from TMDB for a show (matches POST /api/library show upsert). */
export async function syncLibraryShowEpisodes(mediaId: number): Promise<void> {
  const key = await getLibraryTmdbApiKey();
  if (!key) return;

  const media = await db.orm.public.LibraryMedia.whereUnique({
    id: mediaId,
  }).first();
  if (!media || media.type !== "show") return;

  const details = await tmdbApiFetch<{ status: string | null }>(
    `tv/${media.tmdbId}`,
    key,
    { language: TMDB_LANGUAGE_LIBRARY_PERSISTENCE },
  );
  const newTmdbStatus = details.status ?? null;
  // A show only reaches "downloading"/"upgrading" through a show-level grab, and
  // only that grab's terminal transition clears it. If the row is gone — deleted,
  // or lost with an older schema — nothing else recomputes the status, so the
  // show latches there forever. Heal it once no show-level grab is in flight.
  const isStaleGrabLatch =
    (media.status === "downloading" || media.status === "upgrading") &&
    (
      await db.orm.public.DownloadHistory.where({
        mediaId,
        episodeId: null,
        failed: false,
        completedAt: null,
      }).aggregate((a) => ({ n: a.count() }))
    ).n === 0;

  // A downloaded show keeps its status; its airing state follows tmdbStatus.
  const nextStatus = isStaleGrabLatch
    ? // A latched show that never got a file belongs back in the search queue.
      (media.downloadedEpisodeCount ?? 0) > 0
      ? "downloaded"
      : "wanted"
    : null;

  requireRow(
    await db.orm.public.LibraryMedia.whereUnique({ id: mediaId }).updateFirst({
      tmdbStatus: newTmdbStatus,
      ...(nextStatus ? { status: nextStatus } : {}),
    }),
  );
  await db.execute(
    db.raw.sql`
    UPDATE "library_media"
    SET "tmdb_status_refreshed_at" = NOW()
    WHERE "id" = ${mediaId}
  `
      .affectedCount()
      .build(),
  );

  await upsertLibraryShowEpisodesFromTmdb({
    mediaId: media.id,
    tmdbShowId: media.tmdbId,
    apiKey: key,
    languageParams: { language: TMDB_LANGUAGE_LIBRARY_PERSISTENCE },
  });

  // New air dates can leave every aired episode downloaded; re-check the request.
  const { recheckRequestAvailable } = await import(
    "@rawkoon/api/services/mediaRequestNotifications"
  );
  await recheckRequestAvailable(mediaId);
}
