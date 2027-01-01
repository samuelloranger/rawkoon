import { db } from "@rawkoon/api/db/kysely";
import { searchLibraryTarget } from "@rawkoon/api/services/searchLibraryTarget";
import { refreshLibraryMovieDigitalDate } from "@rawkoon/api/services/libraryTmdbRefresh";
import { MAX_LIBRARY_GRAB_ATTEMPTS } from "@rawkoon/api/constants/libraryGrab";
import {
  isGrabSearchDue,
  recordMovieMiss,
} from "@rawkoon/api/services/grab/grabAttempts";
import {
  APP_DISPLAY_TIMEZONE,
  localDateYmd,
  toUtcMidnightDate,
} from "@rawkoon/shared/utils/date";
import { HOUR_MS } from "@rawkoon/shared/units";

/** A future date is re-checked at most about once a day, whatever the schedule. */
const DIGITAL_RELEASE_RECHECK_MS = 20 * HOUR_MS;

export function isDigitalReleaseCheckStale(
  checkedAt: Date | null,
  now: Date = new Date(),
): boolean {
  return (
    !checkedAt ||
    now.getTime() - checkedAt.getTime() >= DIGITAL_RELEASE_RECHECK_MS
  );
}

export async function checkMovieReleases(): Promise<void> {
  // digitalReleaseDate is a DATE column — interpret it as a calendar day in
  // the app's display timezone (TZ env var → NY fallback), not UTC.
  const todayCutoff = toUtcMidnightDate(localDateYmd(APP_DISPLAY_TIMEZONE));

  const movies = await db
    .selectFrom("libraryMedia")
    .select([
      "id",
      "title",
      "searchTitle",
      "originalTitle",
      "year",
      "qualityProfileId",
      "searchAttempts",
      "lastMissAt",
      "digitalReleaseDate",
      "digitalReleaseCheckedAt",
    ])
    .where("type", "=", "movie")
    .where("status", "=", "wanted")
    .where("monitored", "=", true)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("mediaFiles")
            .select("mediaFiles.id")
            .whereRef("mediaFiles.mediaId", "=", "libraryMedia.id"),
        ),
      ),
    )
    .where("searchAttempts", "<", MAX_LIBRARY_GRAB_ATTEMPTS)
    .execute();

  for (const m of movies) {
    try {
      let digital = m.digitalReleaseDate;
      // A released title backing off between searches needs no TMDB call either.
      if (digital && digital <= todayCutoff && !isGrabSearchDue(m)) continue;
      // Re-validate from TMDB when the date is missing, already due, or not
      // checked lately. TMDB community data is mutable: a date cached as
      // "released" can be corrected to a future date (re-fetching avoids
      // burning search attempts on it), and a future date can move earlier.
      if (
        !digital ||
        digital <= todayCutoff ||
        isDigitalReleaseCheckStale(m.digitalReleaseCheckedAt)
      ) {
        try {
          digital = await refreshLibraryMovieDigitalDate(m.id);
        } catch (e) {
          console.warn(
            `[checkMovieReleases] TMDB refresh failed for media ${m.id}:`,
            e,
          );
          continue;
        }
      }
      if (!digital) continue;

      // Not yet released digitally — nothing to search.
      if (digital > todayCutoff) continue;
      if (!isGrabSearchDue(m)) continue;

      const { result, countsAsMiss } = await searchLibraryTarget(
        m,
        { kind: "movie" },
        { trigger: "scheduled" },
      );

      // Grabs, delay holds, a full disk and an already-running grab are not misses.
      if (!countsAsMiss || result.grabbed) continue;

      await recordMovieMiss(m, result.reason);
    } catch (e) {
      console.warn(`[checkMovieReleases] Failed for movie ${m.id}:`, e);
    }
  }
}
