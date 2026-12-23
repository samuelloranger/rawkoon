import { db } from "@rawkoon/api/db/client";

/** Episode statuses that mean the episode has its file; an upgrade keeps the old file. */
export const EPISODE_HAS_FILE_STATUSES = ["downloaded", "upgrading"] as const;

/**
 * True when every episode of the show that has already aired is downloaded.
 * This is the rule behind a show request becoming Available; it does not
 * depend on the show's TMDB airing state, so a complete show that is still
 * airing counts, and a partly downloaded ended show does not.
 *
 * Which episodes count:
 * - Aired means an air date on or before `now`. Episodes with no air date are
 *   left out: nothing says they are out yet.
 * - Specials (season 0) are left out: they are extras, and TMDB sync does not
 *   even import them.
 * - Unmonitored episodes are left out: the administrator told Rawkoon not to
 *   fetch them, so waiting on them would hold the request forever. A skipped
 *   episode stays monitored, so it still blocks until it is fetched.
 * - "Downloaded" means status downloaded or upgrading.
 *
 * At least one such episode is required, so a show with no aired episodes
 * (or none synced yet) is never complete.
 */
export async function allAiredEpisodesDownloaded(
  mediaId: number,
  now: Date = new Date(),
): Promise<boolean> {
  // airDate is a @db.Date column: it compares as the UTC calendar day of `now`,
  // which is what Prisma 7 did with a Date value.
  const aired = () =>
    db.orm.public.LibraryEpisode.where({ mediaId, monitored: true })
      .where((e) => e.season.gt(0))
      .where((e) => e.airDate.lte(now.toISOString().slice(0, 10)));
  const [total, missing] = await Promise.all([
    aired().aggregate((a) => ({ n: a.count() })),
    aired()
      .where((e) => e.status.notIn([...EPISODE_HAS_FILE_STATUSES]))
      .aggregate((a) => ({ n: a.count() })),
  ]);
  return total.n > 0 && missing.n === 0;
}
