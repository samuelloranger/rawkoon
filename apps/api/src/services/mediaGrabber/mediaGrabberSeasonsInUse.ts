import { db } from "@rawkoon/api/db/kysely";
import {
  importWindowMs,
  inFlightGrab,
} from "@rawkoon/api/services/activeShowGrab";
import { parseReleaseSeasonSpan } from "@rawkoon/shared/utils/releaseStructure";

export type SeasonsInUse = { seasons: number[]; all: boolean };

/** Seasons already downloaded, grabbed or carried by a grab in flight; `all` when a series-wide pack is. */
export async function loadSeasonsInUse(mediaId: number): Promise<SeasonsInUse> {
  const windowMs = await importWindowMs();
  const [eps, grabs] = await Promise.all([
    db
      .selectFrom("library_episodes")
      .select((eb) => [
        "season",
        "status",
        eb
          .exists(
            eb
              .selectFrom("media_files")
              .select("id")
              .whereRef("media_files.episode_id", "=", "library_episodes.id"),
          )
          .as("has_files"),
      ])
      .where("media_id", "=", mediaId)
      .where("season", ">", 0)
      .execute(),
    db
      .selectFrom("download_history")
      .leftJoin(
        "library_episodes",
        "library_episodes.id",
        "download_history.episode_id",
      )
      .select([
        "download_history.season",
        "download_history.episode_id",
        "download_history.release_title",
        "library_episodes.season as episode_season",
      ])
      .where((eb) => inFlightGrab(eb, windowMs))
      .where("download_history.media_id", "=", mediaId)
      .execute(),
  ]);
  const seasons = eps
    .filter(
      (e) =>
        e.has_files ||
        ["downloaded", "downloading", "upgrading"].includes(e.status),
    )
    .map((e) => e.season);
  let all = false;
  for (const g of grabs) {
    const s = g.season ?? g.episode_season;
    if (s != null) {
      seasons.push(s);
      continue;
    }
    const span = parseReleaseSeasonSpan(g.release_title);
    if (!span) all = true;
    else for (let n = span.from; n <= span.to; n++) seasons.push(n);
  }
  return { seasons, all };
}
