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
      .selectFrom("libraryEpisodes")
      .select((eb) => [
        "season",
        "status",
        eb
          .exists(
            eb
              .selectFrom("mediaFiles")
              .select("id")
              .whereRef("mediaFiles.episodeId", "=", "libraryEpisodes.id"),
          )
          .as("hasFiles"),
      ])
      .where("mediaId", "=", mediaId)
      .where("season", ">", 0)
      .execute(),
    db
      .selectFrom("downloadHistory")
      .leftJoin(
        "libraryEpisodes",
        "libraryEpisodes.id",
        "downloadHistory.episodeId",
      )
      .select([
        "downloadHistory.season",
        "downloadHistory.episodeId",
        "downloadHistory.releaseTitle",
        "libraryEpisodes.season as episodeSeason",
      ])
      .where((eb) => inFlightGrab(eb, windowMs))
      .where("downloadHistory.mediaId", "=", mediaId)
      .execute(),
  ]);
  const seasons = eps
    .filter(
      (e) =>
        e.hasFiles ||
        ["downloaded", "downloading", "upgrading"].includes(e.status),
    )
    .map((e) => e.season);
  let all = false;
  for (const g of grabs) {
    const s = g.season ?? g.episodeSeason;
    if (s != null) {
      seasons.push(s);
      continue;
    }
    const span = parseReleaseSeasonSpan(g.releaseTitle);
    if (!span) all = true;
    else for (let n = span.from; n <= span.to; n++) seasons.push(n);
  }
  return { seasons, all };
}
