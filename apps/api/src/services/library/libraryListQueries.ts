import { type OrderByItemBuilder, type SqlBool, sql } from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "@rawkoon/api/db/nested";
import { db } from "@rawkoon/api/db/kysely";
import {
  type LibrarySortBy,
  type LibrarySortDir,
  parseLibrarySort,
  slicePage,
} from "@rawkoon/api/routes/library/libraryListQuery";
import { AIRING_STATE_TMDB_STATUSES } from "@rawkoon/api/utils/medias/libraryAiring";
import { containsLikePattern } from "@rawkoon/api/utils/likePattern";
import {
  DEFAULT_TITLE_LANGUAGE,
  type TitleLanguage,
} from "@rawkoon/shared/constants";
import type { AiringState, LibraryMediaStatus } from "@rawkoon/shared/types";

export type LibraryListParams = {
  type?: string;
  status?: LibraryMediaStatus;
  airing?: AiringState;
  q?: string;
  language?: string;
  page?: number;
  limit?: number;
  sort_by?: string;
  sort_dir?: string;
  titleLanguage: TitleLanguage;
};

type Filters = Omit<LibraryListParams, "page" | "limit">;

/** Library items (`m`) with their title in the reader's language (`t`), if there is one. */
function matching(f: Filters) {
  let query = db
    .selectFrom("libraryMedia as m")
    .leftJoin("libraryMediaTitles as t", (join) =>
      join
        .onRef("t.mediaId", "=", "m.id")
        .on("t.language", "=", f.titleLanguage),
    );
  if (f.type) query = query.where("m.type", "=", f.type);
  if (f.status) query = query.where("m.status", "=", f.status);
  if (f.airing) {
    query = query
      .where("m.type", "=", "show")
      .where("m.tmdbStatus", "in", [...AIRING_STATE_TMDB_STATUSES[f.airing]]);
  }
  const pattern = f.q ? containsLikePattern(f.q) : null;
  if (pattern) {
    query =
      f.titleLanguage === DEFAULT_TITLE_LANGUAGE
        ? query.where("m.title", "ilike", pattern)
        : query.where((eb) =>
            eb.or([
              eb("t.title", "ilike", pattern),
              eb("m.title", "ilike", pattern),
            ]),
          );
  }
  if (f.language) {
    const { language } = f;
    query = query.where((eb) =>
      eb.exists(
        eb
          .selectFrom("mediaFiles as f")
          .select("f.id")
          .whereRef("f.mediaId", "=", "m.id")
          .where(sql<SqlBool>`${language} = any(f.language_tags)`),
      ),
    );
  }
  return query;
}

type Matching = ReturnType<typeof matching>;

/**
 * The item as `mapLibraryMedia` reads it. No episodes: their counts and sizes
 * come from columns kept by triggers, and loading them fans out over every file.
 */
function withDetails(query: Matching) {
  return query
    .select([
      "m.id",
      "m.tmdbId",
      "m.type",
      "m.title",
      "m.sortTitle",
      "m.year",
      "m.status",
      "m.tmdbStatus",
      "m.monitored",
      "m.monitorNewSeasons",
      "m.posterUrl",
      "m.overview",
      "m.overrides",
      "m.originalTitle",
      "m.originalLanguage",
      "m.searchTitle",
      "m.searchTitleLanguage",
      "m.digitalReleaseDate",
      "m.qualityProfileId",
      "m.searchAttempts",
      "m.lastSearchAt",
      "m.lastSearchOutcome",
      "m.lastSearchReason",
      "m.lastGrabbedAt",
      "m.totalSizeBytes",
      "m.addedAt",
      "m.updatedAt",
      "m.episodeCount",
      "m.downloadedEpisodeCount",
      "m.seasonCount",
    ])
    .select((eb) => [
      jsonObjectFrom(
        eb
          .selectFrom("qualityProfiles as p")
          .select(["p.id", "p.name"])
          .whereRef("p.id", "=", "m.qualityProfileId"),
      ).as("qualityProfile"),
      jsonArrayFrom(
        eb
          .selectFrom("libraryMediaTitles as l")
          .select(["l.language", "l.title"])
          .whereRef("l.mediaId", "=", "m.id"),
      ).as("titles"),
      jsonArrayFrom(
        eb
          .selectFrom("mediaFiles as f")
          .select((f) => [
            "f.resolution",
            "f.videoCodec",
            "f.hdrFormat",
            "f.audioFormat",
            "f.durationSecs",
            f.fn
              .coalesce("f.languageTags", sql<string[]>`'{}'`)
              .as("languageTags"),
          ])
          .whereRef("f.mediaId", "=", "m.id")
          .orderBy("f.id"),
      ).as("files"),
    ]);
}

/** Ties break on id, so pages never overlap. */
function sorted(
  query: Matching,
  by: LibrarySortBy,
  dir: LibrarySortDir,
  language: TitleLanguage,
) {
  const last = (o: OrderByItemBuilder) =>
    dir === "asc" ? o.asc().nullsLast() : o.desc().nullsLast();
  const ordered = () => {
    switch (by) {
      case "added_at":
        return query.orderBy("m.addedAt", dir);
      case "status":
        return query.orderBy("m.status", dir);
      case "digital_release_date":
        return query.orderBy("m.digitalReleaseDate", last);
      case "year":
        return query.orderBy("m.listYear", last);
      case "file_size":
        return query.orderBy("m.totalSizeBytes", last);
      case "last_grabbed_at":
        // Never grabbed counts as oldest.
        return query.orderBy("m.lastGrabbedAt", (o) =>
          dir === "asc" ? o.asc().nullsFirst() : o.desc().nullsLast(),
        );
      case "title":
        if (language === DEFAULT_TITLE_LANGUAGE)
          return query.orderBy("m.listTitle", dir);
        // A title set by hand wins over the translation.
        return query.orderBy(
          sql`case when m.overrides->>'title' is not null then m.list_title
            else coalesce(t.sort_title, m.list_title) end`,
          dir,
        );
    }
  };
  return ordered().orderBy("m.id", dir);
}

/**
 * Library rows for one list request, plus how the route must map them:
 * `mapTitleLanguage` is passed to the mapper, `resortLanguage` is set when the
 * rows must be re-sorted by the localized title.
 */
export async function queryLibraryList(params: LibraryListParams) {
  const { page, limit, titleLanguage } = params;
  const localized = titleLanguage !== DEFAULT_TITLE_LANGUAGE;
  const paged = page !== undefined || limit !== undefined;
  const take = Math.min(Math.max(1, limit ?? 60), 100);
  const { sortBy, sortDir } = parseLibrarySort(params.sort_by, params.sort_dir);

  const [found, counts] = await Promise.all([
    paged
      ? withDetails(sorted(matching(params), sortBy, sortDir, titleLanguage))
          .limit(take + 1)
          .offset((Math.max(1, page ?? 1) - 1) * take)
          .execute()
      : // Whole-list path for callers other than the Library page.
        withDetails(matching(params).orderBy("m.title")).limit(5000).execute(),
    matching({ ...params, type: undefined })
      .select((eb) => [
        "m.type",
        eb.cast<number>(eb.fn.countAll(), "integer").as("count"),
      ])
      .groupBy("m.type")
      .execute(),
  ]);
  const { items: rows, has_more } = paged
    ? slicePage(found, take)
    : { items: found, has_more: false };

  return {
    rows,
    has_more,
    mapTitleLanguage: !paged || localized ? titleLanguage : undefined,
    resortLanguage: !paged && localized ? titleLanguage : undefined,
    movie_count: counts.find((c) => c.type === "movie")?.count ?? 0,
    show_count: counts.find((c) => c.type === "show")?.count ?? 0,
  };
}

function randomPlayable(take: number, exclude: number[]) {
  let query = matching({ titleLanguage: DEFAULT_TITLE_LANGUAGE })
    .where((eb) =>
      eb.or([
        eb("m.status", "in", ["downloaded", "upgrading"]),
        eb("m.downloadedEpisodeCount", ">", 0),
      ]),
    )
    .orderBy(sql`random()`);
  if (exclude.length > 0) query = query.where("m.id", "not in", exclude);
  return withDetails(query).limit(take).execute();
}

/** Random playable titles; `exclude` is tried first, then topped up when too few remain. */
export async function queryRandomLibraryItems(take: number, exclude: number[]) {
  const rows = await randomPlayable(take, exclude);
  if (rows.length < take && exclude.length > 0) {
    const got = rows.map((r) => r.id);
    rows.push(...(await randomPlayable(take - rows.length, got)));
  }
  return rows;
}

export function findLibraryItemById(id: number) {
  return withDetails(
    matching({ titleLanguage: DEFAULT_TITLE_LANGUAGE }).where("m.id", "=", id),
  ).executeTakeFirst();
}
