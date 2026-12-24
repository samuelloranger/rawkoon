import { and, or } from "@prisma/orm-postgres/orm-client";

import { db } from "@rawkoon/api/db/client";
import { includeLibraryMedia } from "@rawkoon/api/services/library/libraryListBuilders";
import {
  parseLibrarySort,
  slicePage,
} from "@rawkoon/api/routes/library/libraryListQuery";
import { applyLibraryOrder } from "@rawkoon/api/services/library/libraryListBuilders";
import {
  DEFAULT_TITLE_LANGUAGE,
  type TitleLanguage,
} from "@rawkoon/shared/constants";
import type { AiringState } from "@rawkoon/shared/types";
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
 * With `searchLanguage`, `q` also matches the title in that language.
 */
function filtered(
  f: Omit<
    LibraryListParams,
    "titleLanguage" | "page" | "limit" | "sort_by" | "sort_dir"
  >,
  withType: boolean,
  searchLanguage?: TitleLanguage,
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
    .with((c) => {
      if (!q) return undefined;
      const pattern = `%${q}%`;
      if (!searchLanguage) return c.where((m) => m.title.ilike(pattern));
      return c.where((m) =>
        or(
          m.title.ilike(pattern),
          m.titles.some((t) =>
            and(t.language.eq(searchLanguage), t.title.ilike(pattern)),
          ),
        ),
      );
    })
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

  const localized =
    titleLanguage !== DEFAULT_TITLE_LANGUAGE ? titleLanguage : undefined;

  const countsPromise = filtered(filters, false, localized)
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
    resortLanguage = localized;
  } else {
    const take = Math.min(Math.max(1, limit ?? 60), 100);
    const skip = (Math.max(1, page ?? 1) - 1) * take;

    // Every sort pages in the database.
    const found = await includeLibraryMedia(
      applyLibraryOrder(
        filtered(filters, true, localized),
        sortBy,
        sortDir,
        localized,
      )
        .offset(skip)
        .limit(take + 1),
    ).all();
    const sliced = slicePage(found, take);
    has_more = sliced.has_more;
    rows = sliced.items;
    mapTitleLanguage = localized;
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
