import { and, or } from "@prisma/orm-postgres/orm-client";
import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";

/** Wanted movies with no file whose digital release is on or before the early cutoff. */
export const wantedRssMovies = (earlyMovieCutoff: Date) =>
  db.orm.public.LibraryMedia.where({
    type: "movie",
    status: "wanted",
    monitored: true,
  })
    .where((m) => m.files.none())
    .where((m) => m.digitalReleaseDate.lte(earlyMovieCutoff))
    .select(
      "id",
      "digitalReleaseDate",
      "title",
      "searchTitle",
      "originalTitle",
      "year",
      "qualityProfileId",
    )
    .all();

/** Wanted, aired, file-less episodes of monitored shows, with their media. `episodeCutoff` is a calendar day. */
export async function wantedRssEpisodes(episodeCutoff: string) {
  const rows = await db.orm.public.LibraryEpisode.where({
    status: "wanted",
    monitored: true,
  })
    .where((e) => e.airDate.lte(episodeCutoff))
    .where((e) => e.files.none())
    .where((e) => e.media.some({ type: "show", monitored: true }))
    .include("media", (m) =>
      m.select(
        "id",
        "title",
        "searchTitle",
        "originalTitle",
        "qualityProfileId",
      ),
    )
    .all();
  // media is a required relation; the include types it as nullable.
  return rows.map((ep) => ({ ...ep, media: requireRow(ep.media) }));
}

/** Monitored episodes of each (media, season) pair. */
export const monitoredSeasonEpisodes = (
  pairs: { mediaId: number; season: number }[],
) =>
  db.orm.public.LibraryEpisode.where((e) =>
    or(
      ...pairs.map((p) => and(e.mediaId.eq(p.mediaId), e.season.eq(p.season))),
    ),
  )
    .where({ monitored: true })
    .select("mediaId", "season")
    .all();
