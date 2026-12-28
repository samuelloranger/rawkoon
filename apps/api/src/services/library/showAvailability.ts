import type { ExpressionBuilder } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";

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
  const aired = (eb: ExpressionBuilder<DB, "library_episodes">) =>
    eb.and([
      eb("media_id", "=", mediaId),
      eb("season", ">", 0),
      eb("monitored", "=", true),
      eb("air_date", "<=", now),
    ]);
  const [total, missing] = await Promise.all([
    db
      .selectFrom("library_episodes")
      .select((eb) => eb.fn.countAll().as("n"))
      .where(aired)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("library_episodes")
      .select((eb) => eb.fn.countAll().as("n"))
      .where((eb) =>
        eb.and([
          aired(eb),
          eb("status", "not in", [...EPISODE_HAS_FILE_STATUSES]),
        ]),
      )
      .executeTakeFirstOrThrow(),
  ]);
  return Number(total.n) > 0 && Number(missing.n) === 0;
}
