import type {
  DashboardHeroItem,
  DashboardHeroResponse,
  DiscoverDeckResponse,
} from "@rawkoon/shared/types";
import { DAY_MS } from "@rawkoon/shared/units";

export const HERO_MAX_ITEMS = 5;
export const HERO_ARRIVAL_WINDOW_MS = 7 * DAY_MS;
/** Candidates examined before giving up on finding enough backdrops. */
const HERO_CANDIDATE_POOL = 15;
/** Backdrop lookups run this many at a time, and stop once the hero is full. */
const HERO_BACKDROP_BATCH = 5;

export interface HeroArrivalCandidate {
  libraryId: number;
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  overview: string | null;
  posterUrl: string | null;
  year: number | null;
  /** The library override backdrop, when one is set. */
  overrideBackdropUrl: string | null;
  arrivedAt: Date;
  seasonNumber: number | null;
  episodeNumber: number | null;
}

export interface HomeHeroDeps {
  /** Latest successful import per media in the window, newest first. */
  loadArrivals(since: Date, limit: number): Promise<HeroArrivalCandidate[]>;
  /** The TMDB backdrop for a title, or null when TMDB has none or is off. */
  loadTmdbBackdrop(
    mediaType: "movie" | "tv",
    tmdbId: number,
  ): Promise<string | null>;
  /** The personalized-or-trending deck; null when TMDB is not configured. */
  loadDeck(limit: number): Promise<DiscoverDeckResponse | null>;
}

async function buildArrivalItems(
  deps: HomeHeroDeps,
  now: Date,
): Promise<DashboardHeroItem[]> {
  const since = new Date(now.getTime() - HERO_ARRIVAL_WINDOW_MS);
  const candidates = await deps.loadArrivals(since, HERO_CANDIDATE_POOL);

  const resolve = async (
    c: HeroArrivalCandidate,
  ): Promise<DashboardHeroItem | null> => {
    const backdrop =
      c.overrideBackdropUrl ??
      (await deps.loadTmdbBackdrop(c.mediaType, c.tmdbId).catch(() => null));
    if (!backdrop) return null;
    return {
      source: "arrivals",
      library_id: c.libraryId,
      tmdb_id: c.tmdbId,
      media_type: c.mediaType,
      title: c.title,
      overview: c.overview,
      backdrop_url: backdrop,
      poster_url: c.posterUrl,
      arrived_at: c.arrivedAt.toISOString(),
      season_number: c.seasonNumber,
      episode_number: c.episodeNumber,
      year: c.year,
    };
  };

  const items: DashboardHeroItem[] = [];
  for (
    let i = 0;
    i < candidates.length && items.length < HERO_MAX_ITEMS;
    i += HERO_BACKDROP_BATCH
  ) {
    const batch = await Promise.all(
      candidates.slice(i, i + HERO_BACKDROP_BATCH).map(resolve),
    );
    for (const item of batch) if (item) items.push(item);
  }
  return items.slice(0, HERO_MAX_ITEMS);
}

function buildDeckItems(deck: DiscoverDeckResponse): DashboardHeroItem[] {
  const source = deck.source === "personalized" ? "for_you" : "trending";
  const items: DashboardHeroItem[] = [];
  for (const d of deck.items) {
    if (!d.backdrop_url) continue;
    items.push({
      source,
      library_id: null,
      tmdb_id: d.tmdb_id,
      media_type: d.media_type,
      title: d.title,
      overview: d.overview,
      backdrop_url: d.backdrop_url,
      poster_url: d.poster_url,
      arrived_at: null,
      season_number: null,
      episode_number: null,
      year: d.release_year,
    });
    if (items.length === HERO_MAX_ITEMS) break;
  }
  return items;
}

/** Recent arrivals first, then discover-deck picks to fill the hero. */
export async function buildHomeHero(
  deps: HomeHeroDeps,
  now: Date = new Date(),
): Promise<DashboardHeroResponse> {
  const arrivals = await buildArrivalItems(deps, now);
  if (arrivals.length >= HERO_MAX_ITEMS) return { items: arrivals };

  const deck = await deps.loadDeck(HERO_CANDIDATE_POOL * 2);
  if (!deck) return { items: arrivals };
  const shown = new Set(arrivals.map((i) => `${i.media_type}:${i.tmdb_id}`));
  const picks = buildDeckItems(deck).filter(
    (i) => !shown.has(`${i.media_type}:${i.tmdb_id}`),
  );
  return { items: [...arrivals, ...picks].slice(0, HERO_MAX_ITEMS) };
}
