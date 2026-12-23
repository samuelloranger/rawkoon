import { Prisma } from "@prisma/client";
import { and } from "@prisma/orm-postgres/orm-client";

import { prisma } from "@rawkoon/api/db";
import { db } from "@rawkoon/api/db/client";
import { includeLibraryMedia } from "@rawkoon/api/services/library/libraryListBuilders";
import {
  parseLibrarySort,
  slicePage,
} from "@rawkoon/api/routes/library/libraryListQuery";
import { applyLibraryOrder } from "@rawkoon/api/services/library/libraryListBuilders";
import {
  buildLocalizedCountQuery,
  buildLocalizedIdQuery,
} from "@rawkoon/api/routes/library/libraryLocalizedListQuery";
import {
  DEFAULT_TITLE_LANGUAGE,
  type TitleLanguage,
} from "@rawkoon/shared/constants";
import type { AiringState } from "@rawkoon/shared/types";
import { ilikeExactPattern } from "@rawkoon/api/utils/ilikeExactPattern";
import { AIRING_STATE_TMDB_STATUSES } from "@rawkoon/api/utils/medias/libraryAiring";

export type LibraryListParams = {
  type?: string;
  status?: string;
  airing?: AiringState;
  q?: string;
  language?: string;
  page?: number;
  limit?: number;
  sort_by?: string;
  sort_dir?: string;
  titleLanguage: TitleLanguage;
};

/**
 * The list's filters, each applied only when set. The counts use the same
 * filters without the media type, so the type split is counted from them.
 */
function filtered(
  f: Omit<
    LibraryListParams,
    "titleLanguage" | "page" | "limit" | "sort_by" | "sort_dir"
  >,
  withType: boolean,
) {
  const { status, airing, q, language, type } = f;
  return db.orm.public.LibraryMedia.with((c) =>
    status ? c.where({ status }) : undefined,
  )
    .with((c) =>
      airing
        ? c.where((m) =>
            and(
              m.type.eq("show"),
              m.tmdbStatus.in([...AIRING_STATE_TMDB_STATUSES[airing]]),
            ),
          )
        : undefined,
    )
    .with((c) =>
      q
        ? c.where((m) => m.title.ilike(`%${ilikeExactPattern(q)}%`))
        : undefined,
    )
    .with((c) =>
      language && language.length > 0
        ? c.where((m) =>
            m.files.some((file, { fns }) =>
              fns.raw`${language} = ANY(${file.languageTags})`.returns(
                "pg/bool@1",
              ),
            ),
          )
        : undefined,
    )
    .with((c) => (withType && type ? c.where({ type }) : undefined));
}

async function randomWatchableIds(
  take: number,
  exclude: number[],
): Promise<number[]> {
  // An empty exclude list gives '{}', and `id <> ALL('{}')` is true for every row.
  const rows = await db.query(
    db.raw.sql`
      SELECT id FROM library_media
      WHERE (status IN ('downloaded', 'upgrading') OR downloaded_episode_count > 0)
        AND id <> ALL(string_to_array(${exclude.join(",")}, ',')::int4[])
      ORDER BY random() LIMIT ${take}`
      .returnsRow({ id: db.sql.public.library_media.columns.id })
      .build(),
  );
  return rows.map((r) => r.id);
}

async function hydrateInOrder(ids: number[]) {
  const rows = await includeLibraryMedia(
    db.orm.public.LibraryMedia.where((m) => m.id.in(ids)),
  ).all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids
    .map((id) => byId.get(id))
    .filter((r): r is (typeof rows)[number] => r !== undefined);
}

/**
 * Library rows for one list request, plus how the route must map them:
 * `mapTitleLanguage` is passed to the mapper, `resortLanguage` is set when the
 * rows must be re-sorted by the localized title.
 */
export async function queryLibraryList(params: LibraryListParams) {
  const { type, status, airing, q, language, page, limit, sort_by, sort_dir } =
    params;
  const { titleLanguage } = params;
  const filters = { type, status, airing, q, language };

  const countsPromise: Promise<{ type: string; count: number }[]> =
    titleLanguage !== DEFAULT_TITLE_LANGUAGE && q
      ? prisma
          .$queryRaw<{ type: string; _count: number }[]>(
            buildLocalizedCountQuery({
              language: titleLanguage,
              status,
              airing,
              q,
              fileLanguage: language,
            }),
          )
          .then((rows) => rows.map((r) => ({ type: r.type, count: r._count })))
      : filtered(filters, false)
          .groupBy("type")
          .aggregate((a) => ({ count: a.count() }));

  const paged = page !== undefined || limit !== undefined;
  const { sortBy, sortDir } = parseLibrarySort(sort_by, sort_dir);

  let has_more = false;
  let mapTitleLanguage: TitleLanguage | undefined;
  let resortLanguage: TitleLanguage | undefined;
  let rows: Awaited<ReturnType<typeof hydrateInOrder>>;

  if (!paged) {
    // Legacy full-list path (title asc) for non-Library-page callers.
    rows = await includeLibraryMedia(
      filtered(filters, true)
        .orderBy((m) => m.title.asc())
        .limit(5000),
    ).all();
    mapTitleLanguage = titleLanguage;
    // This path sorts in SQL on the English title; re-sort on what the
    // caller will actually see.
    if (titleLanguage !== DEFAULT_TITLE_LANGUAGE)
      resortLanguage = titleLanguage;
  } else {
    const take = Math.min(Math.max(1, limit ?? 60), 100);
    const skip = (Math.max(1, page ?? 1) - 1) * take;

    // Every sort pages in the database (skip/take or LIMIT/OFFSET).
    if (titleLanguage === DEFAULT_TITLE_LANGUAGE) {
      // English keeps the pure-Prisma path: persisted columns, skip/take.
      const found = await includeLibraryMedia(
        applyLibraryOrder(filtered(filters, true), sortBy, sortDir)
          .offset(skip)
          .limit(take + 1),
      ).all();
      const sliced = slicePage(found, take);
      has_more = sliced.has_more;
      rows = sliced.items;
      mapTitleLanguage = undefined;
    } else {
      // Prisma cannot order by a to-many relation column, so resolve the
      // page's ids in SQL and hydrate them through the normal include.
      const idRows = await prisma.$queryRaw<{ id: number }[]>(
        buildLocalizedIdQuery({
          language: titleLanguage,
          type,
          status,
          airing,
          q,
          fileLanguage: language,
          sortBy,
          sortDir,
          take: take + 1,
          skip,
        }),
      );
      const sliced = slicePage(idRows, take);
      has_more = sliced.has_more;
      rows = await hydrateInOrder(sliced.items.map((r) => r.id));
      mapTitleLanguage = titleLanguage;
    }
  }

  const counts = await countsPromise;
  return {
    rows,
    has_more,
    mapTitleLanguage,
    resortLanguage,
    movie_count: counts.find((c) => c.type === "movie")?.count ?? 0,
    show_count: counts.find((c) => c.type === "show")?.count ?? 0,
  };
}

/** Random playable titles; `exclude` is tried first, then topped up when too few remain. */
export async function queryRandomLibraryItems(take: number, exclude: number[]) {
  const ids = await randomWatchableIds(take, exclude);
  if (ids.length < take && exclude.length > 0) {
    const more = await randomWatchableIds(take - ids.length, ids);
    ids.push(...more);
  }
  return hydrateInOrder(ids);
}

export function findLibraryItemById(id: number) {
  return includeLibraryMedia(db.orm.public.LibraryMedia.where({ id })).first();
}
