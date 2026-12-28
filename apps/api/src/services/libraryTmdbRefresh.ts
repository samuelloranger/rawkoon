import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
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

  const row = await db
    .selectFrom("library_media")
    .selectAll()
    .where("id", "=", mediaId)
    .executeTakeFirst();
  const m = row && camelRow(row);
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
  await touch(db, "library_media")
    .set({
      digital_release_date: picked,
      digital_release_checked_at: new Date(),
    })
    .where("id", "=", mediaId)
    .returning("id")
    .executeTakeFirstOrThrow();
  return picked;
}

/** Re-sync season/episode list from TMDB for a show (matches POST /api/library show upsert). */
export async function syncLibraryShowEpisodes(mediaId: number): Promise<void> {
  const key = await getLibraryTmdbApiKey();
  if (!key) return;

  const row = await db
    .selectFrom("library_media")
    .selectAll()
    .where("id", "=", mediaId)
    .executeTakeFirst();
  const media = row && camelRow(row);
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
    Number(
      (
        await db
          .selectFrom("download_history")
          .select((eb) => eb.fn.countAll().as("n"))
          .where("media_id", "=", mediaId)
          .where("episode_id", "is", null)
          .where("failed", "=", false)
          .where("completed_at", "is", null)
          .executeTakeFirstOrThrow()
      ).n,
    ) === 0;

  // A downloaded show keeps its status; its airing state follows tmdbStatus.
  const nextStatus = isStaleGrabLatch
    ? // A latched show that never got a file belongs back in the search queue.
      (media.downloadedEpisodeCount ?? 0) > 0
      ? "downloaded"
      : "wanted"
    : null;

  await touch(db, "library_media")
    .set({
      tmdb_status: newTmdbStatus,
      ...(nextStatus ? { status: nextStatus } : {}),
    })
    .where("id", "=", mediaId)
    .returning("id")
    .executeTakeFirstOrThrow();
  await sql`
    UPDATE "library_media"
    SET "tmdb_status_refreshed_at" = NOW()
    WHERE "id" = ${mediaId}
  `.execute(db);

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
