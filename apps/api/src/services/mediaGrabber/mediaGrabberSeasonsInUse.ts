import { db } from "@rawkoon/api/db/client";
import { inFlightGrabCondition } from "@rawkoon/api/services/activeShowGrab";
import { parseReleaseSeasonSpan } from "@rawkoon/shared/utils/releaseStructure";

export type SeasonsInUse = { seasons: number[]; all: boolean };

/** Seasons already downloaded, grabbed or carried by a grab in flight; `all` when a series-wide pack is. */
export async function loadSeasonsInUse(mediaId: number): Promise<SeasonsInUse> {
  const inFlight = await inFlightGrabCondition();
  const [eps, grabs] = await Promise.all([
    db.orm.public.LibraryEpisode.where({ mediaId })
      .where((e) => e.season.gt(0))
      .select("season", "status")
      .include("files", (f) => f.count())
      .all(),
    db.orm.public.DownloadHistory.where(inFlight)
      .where({ mediaId })
      .select("season", "episodeId", "releaseTitle")
      .include("episode", (e) => e.select("season"))
      .all(),
  ]);
  const seasons = eps
    .filter(
      (e) =>
        e.files > 0 ||
        ["downloaded", "downloading", "upgrading"].includes(e.status),
    )
    .map((e) => e.season);
  let all = false;
  for (const g of grabs) {
    const s = g.season ?? g.episode?.season;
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
