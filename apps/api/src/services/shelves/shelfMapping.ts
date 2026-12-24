import type {
  ShelfCover,
  ShelfDetail,
  ShelfEntryView,
  ShelfMediaType,
  ShelfOrderMode,
  ShelfRules,
  ShelfSummary,
} from "@rawkoon/shared/types";
import { db } from "@rawkoon/api/db/kysely";
import { posterUrlOf } from "./shelfTmdb";
import { isVisibleNow, sortEntries } from "./shelfVisibility";

export interface ShelfRow {
  id: number;
  name: string;
  description: string | null;
  orderMode: string;
  coverStyle: string;
  coverTmdbId: number | null;
  coverType: string | null;
  coverFile: string | null;
  coverUrl: string | null;
  homeRow: boolean;
  visibleFrom: string | null;
  visibleTo: string | null;
  seedKey: string | null;
  rules: unknown;
  autoJoin: boolean;
  position: number;
}

export interface ShelfEntryRow {
  id: number;
  shelfId: number;
  tmdbId: number;
  type: string;
  season: number | null;
  position: number;
  groupLabel: string | null;
  source: string;
  excluded: boolean;
  title: string;
  year: number | null;
  posterPath: string | null;
  addedAt: Date;
}

export interface LibraryRef {
  id: number;
  title: string;
  year: number | null;
  posterUrl: string | null;
  overrides: unknown;
  /** TMDB vote average once the title's facts are fetched; orders `rating` shelves. */
  voteAverage?: number | null;
}

const overridesOf = (ref: LibraryRef): Record<string, unknown> => {
  const raw = ref.overrides;
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
};

const refKey = (type: string, tmdbId: number) => `${type}:${tmdbId}`;

/** Poster and backdrop overrides win over the stored TMDB artwork, as in the library. */
export function libraryArtwork(ref: LibraryRef): {
  posterUrl: string | null;
  backdropUrl: string | null;
  title: string | null;
  year: number | null;
} {
  const ov = overridesOf(ref);
  return {
    posterUrl:
      typeof ov.poster_url === "string" ? ov.poster_url : ref.posterUrl,
    backdropUrl: typeof ov.backdrop_url === "string" ? ov.backdrop_url : null,
    title: typeof ov.title === "string" ? ov.title : ref.title,
    year: typeof ov.year === "number" ? ov.year : ref.year,
  };
}

/**
 * Resolve a shelf's entries against the library in one query. A title the
 * library lacks keeps the title, year and poster stored when it was added.
 */
export async function loadLibraryRefs(
  entries: Array<{ tmdbId: number; type: string }>,
): Promise<Map<string, LibraryRef>> {
  const refs = new Map<string, LibraryRef>();
  if (!entries.length) return refs;
  const tmdbIds = [...new Set(entries.map((e) => e.tmdbId))];
  const rows = await db
    .selectFrom("library_media")
    .select([
      "id",
      "tmdb_id",
      "type",
      "title",
      "year",
      "poster_url",
      "overrides",
      "vote_average",
    ])
    .where("tmdb_id", "in", tmdbIds)
    .execute();
  for (const row of rows) {
    refs.set(refKey(row.type, row.tmdb_id), {
      id: row.id,
      title: row.title,
      year: row.year,
      posterUrl: row.poster_url,
      overrides: row.overrides,
      voteAverage: row.vote_average,
    });
  }
  return refs;
}

/** The seasons of each show the library has downloaded, keyed as a ref: `show:tmdbId`. */
export type SeasonAvailability = Map<string, Set<number>>;

/**
 * Which seasons of the shows on a shelf are downloaded. A season entry placed on
 * its own is "in the library" only when that season is, not merely its show.
 */
export async function loadLibrarySeasons(
  entries: Array<{ tmdbId: number; type: string; season: number | null }>,
): Promise<SeasonAvailability> {
  const tmdbIds = [
    ...new Set(
      entries
        .filter((e) => e.type === "show" && e.season != null)
        .map((e) => e.tmdbId),
    ),
  ];
  const seasons: SeasonAvailability = new Map();
  if (!tmdbIds.length) return seasons;
  const shows = await db
    .selectFrom("library_media")
    .select(["id", "tmdb_id"])
    .where("tmdb_id", "in", tmdbIds)
    .where("type", "=", "show")
    .execute();
  if (!shows.length) return seasons;
  const downloaded = await db
    .selectFrom("library_episodes")
    .select(["media_id", "season"])
    .where(
      "media_id",
      "in",
      shows.map((show) => show.id),
    )
    .where("status", "=", "downloaded")
    .execute();
  const bySeries = new Map<number, Set<number>>();
  for (const episode of downloaded) {
    const set = bySeries.get(episode.media_id) ?? new Set<number>();
    set.add(episode.season);
    bySeries.set(episode.media_id, set);
  }
  for (const show of shows) {
    seasons.set(
      refKey("show", show.tmdb_id),
      bySeries.get(show.id) ?? new Set(),
    );
  }
  return seasons;
}

export function mapShelfEntry(
  entry: ShelfEntryRow,
  ref: LibraryRef | undefined,
  seasons?: SeasonAvailability,
): ShelfEntryView {
  const art = ref ? libraryArtwork(ref) : null;
  // A whole title needs only the show; a season needs that season downloaded
  const seasonThere =
    entry.season == null ||
    seasons?.get(refKey(entry.type, entry.tmdbId))?.has(entry.season) === true;
  const there = !!ref && seasonThere;
  return {
    id: entry.id,
    tmdb_id: entry.tmdbId,
    type: entry.type === "show" ? "show" : "movie",
    season: entry.season,
    title: art?.title ?? entry.title,
    year: art?.year ?? entry.year,
    poster_url: art ? art.posterUrl : posterUrlOf(entry.posterPath),
    backdrop_url: art?.backdropUrl ?? null,
    group_label: entry.groupLabel,
    position: entry.position,
    in_library: there,
    library_id: there ? (ref?.id ?? null) : null,
    source: entry.source === "rule" ? "rule" : "manual",
    reason: null,
    excluded: entry.excluded,
  };
}

export function mapShelfEntries(
  rawEntries: ShelfEntryRow[],
  refs: Map<string, LibraryRef>,
  mode: ShelfOrderMode,
  includeExcluded: boolean,
  seasons?: SeasonAvailability,
): ShelfEntryView[] {
  const visible = includeExcluded
    ? rawEntries
    : rawEntries.filter((e) => !e.excluded);
  // Ratings come from the library's facts; entries without them sort after rated ones
  const ordered =
    mode === "rating"
      ? visible.map((entry) => ({
          ...entry,
          voteAverage:
            refs.get(refKey(entry.type, entry.tmdbId))?.voteAverage ?? null,
        }))
      : visible;
  return sortEntries(mode, ordered).map((entry) =>
    mapShelfEntry(entry, refs.get(refKey(entry.type, entry.tmdbId)), seasons),
  );
}

export function mapShelfCover(
  shelf: ShelfRow,
  entries: ShelfEntryView[],
  backdropUrl: string | null,
  origin: string,
): ShelfCover {
  if (shelf.coverStyle === "upload") {
    // Absolute for the client that asked: a phone and a TV reach the server by different hosts
    return {
      style: "upload",
      url: shelf.coverFile
        ? `${origin}/api/shelves/covers/${shelf.coverFile}`
        : null,
    };
  }
  if (shelf.coverStyle === "backdrop") {
    // A picked image wins over the cover title's first backdrop
    return { style: "backdrop", backdrop_url: shelf.coverUrl ?? backdropUrl };
  }
  const posters = entries
    .map((e) => e.poster_url)
    .filter((url): url is string => !!url)
    .slice(0, 4);
  return { style: "mosaic", posters };
}

export function mapShelfSummary(input: {
  shelf: ShelfRow;
  entries: ShelfEntryView[];
  backdropUrl: string | null;
  isAdmin: boolean;
  /** The scheme and host the client reached, for an uploaded cover's URL. */
  origin: string;
  now?: Date;
}): ShelfSummary {
  const { shelf, entries, backdropUrl, isAdmin, origin, now } = input;
  return {
    id: shelf.id,
    name: shelf.name,
    description: shelf.description,
    cover: mapShelfCover(shelf, entries, backdropUrl, origin),
    entry_count: entries.length,
    in_library_count: entries.filter((e) => e.in_library).length,
    home_row: shelf.homeRow,
    visible_from: shelf.visibleFrom,
    visible_to: shelf.visibleTo,
    visible_now: isVisibleNow(shelf.visibleFrom, shelf.visibleTo, now),
    order_mode: orderModeOf(shelf.orderMode),
    cover_tmdb_id: shelf.coverTmdbId,
    cover_type:
      shelf.coverType === "show"
        ? "show"
        : shelf.coverType === "movie"
          ? "movie"
          : null,
    seed_key: shelf.seedKey,
    // Rules are an editor's concern; everyone else sees a plain shelf
    rules: isAdmin ? rulesOf(shelf.rules) : null,
    auto_join: isAdmin && shelf.autoJoin,
  };
}

export function mapShelfDetail(
  summary: ShelfSummary,
  entries: ShelfEntryView[],
): ShelfDetail {
  return { ...summary, entries };
}

/** The stored rules JSON, or null when the shelf has none. */
export function rulesOf(value: unknown): ShelfRules | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as ShelfRules)
    : null;
}

export function orderModeOf(value: string): ShelfOrderMode {
  return value === "release" || value === "rating" || value === "added"
    ? value
    : "manual";
}

export function shelfTypeOf(value: string): ShelfMediaType {
  return value === "show" ? "show" : "movie";
}
