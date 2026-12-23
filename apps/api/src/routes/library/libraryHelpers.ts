/**
 * Shared helpers used across library sub-routers.
 * Exported for use in libraryListRoutes, libraryMetaRoutes, libraryGrabRoutes, etc.
 */

import {
  DEFAULT_TITLE_LANGUAGE,
  type TitleLanguage,
} from "@rawkoon/shared/constants";
import type { Context } from "hono";
import type { Env } from "@rawkoon/api/honoEnv";
import type { SearchOutcome } from "@rawkoon/shared/types";
import { airingStateOf } from "@rawkoon/api/utils/medias/libraryAiring";
import { db } from "@rawkoon/api/db/client";

/** A LibraryMedia collection, as the Prisma 8 client types it. */
type LibraryMediaQuery = typeof db.orm.public.LibraryMedia;

export function computeTotalSizeBytes(
  files: { sizeBytes: bigint }[],
  episodes: { files: { sizeBytes: bigint }[] }[],
): string | null {
  let total = 0n;
  for (const f of files) total += f.sizeBytes;
  for (const ep of episodes) for (const f of ep.files) total += f.sizeBytes;
  return total === 0n ? null : total.toString();
}

type MappableFile = {
  sizeBytes: bigint;
  resolution: number | null;
  videoCodec: string | null;
  hdrFormat: string | null;
  audioFormat: string | null;
  durationSecs: number | null;
  languageTags: readonly string[];
};

type MappableEpisode = {
  status: string;
  season: number;
  files: { sizeBytes: bigint }[];
};

/** What the requester may see of an item; pass to mapLibraryMedia. */
export function adminView(c: Context<Env>): { isAdmin: boolean } {
  return { isAdmin: c.get("user")?.is_admin === true };
}

export function mapLibraryMedia(
  item: {
    id: number;
    tmdbId: number;
    type: string;
    title: string;
    sortTitle: string | null;
    year: number | null;
    status: string;
    tmdbStatus: string | null;
    monitored: boolean;
    monitorNewSeasons?: boolean;
    posterUrl: string | null;
    overview: string | null;
    overrides?: unknown;
    originalTitle?: string | null;
    originalLanguage?: string | null;
    searchTitle?: string | null;
    searchTitleLanguage?: string | null;
    digitalReleaseDate: Date | null;
    qualityProfileId: number | null;
    searchAttempts: number;
    lastSearchAt?: Date | null;
    lastSearchOutcome?: string | null;
    lastSearchReason?: string | null;
    qualityProfile: { id: number; name: string } | null;
    lastGrabbedAt?: Date | null;
    totalSizeBytes?: bigint | null;
    downloadHistories?: { grabbedAt: Date }[];
    addedAt: Date;
    updatedAt: Date;
    episodeCount?: number | null;
    downloadedEpisodeCount?: number | null;
    seasonCount?: number | null;
    files?: MappableFile[];
    episodes?: MappableEpisode[];
    titles?: { language: string; title: string }[];
  },
  titleLanguage: TitleLanguage = DEFAULT_TITLE_LANGUAGE,
  /** The last search reason is admin-only; omitting this hides it. */
  view: { isAdmin?: boolean } = {},
) {
  const files = item.files ?? [];
  const episodes = item.episodes ?? [];

  // Parse the overrides JSON (Prisma returns it as unknown)
  const ov = (item.overrides ?? {}) as Record<string, unknown>;

  // English is the stored column, so it needs no lookup; a missing row for any
  // other locale falls back to it rather than blanking the title.
  const localizedTitle =
    titleLanguage === DEFAULT_TITLE_LANGUAGE
      ? null
      : (item.titles?.find((t) => t.language === titleLanguage)?.title ?? null);

  // Pick the file with the highest resolution (falls back to first file)
  const bestFile = files.length
    ? files.reduce((best, f) =>
        (f.resolution ?? 0) > (best.resolution ?? 0) ? f : best,
      )
    : null;

  // Prefer the persisted rollups (DB trigger). Loading the episode rows just to
  // count them made one page of shows pull tens of thousands of rows; the
  // in-memory tally is kept only for callers that still pass `episodes`.
  const hasRollups = item.episodeCount !== undefined;
  const episodeCount = hasRollups
    ? (item.episodeCount ?? null)
    : episodes.length || null;
  const downloadedEpisodeCount = hasRollups
    ? (item.downloadedEpisodeCount ?? null)
    : episodes.length > 0
      ? episodes.filter((e) => e.status === "downloaded").length
      : null;
  const seasonCount = hasRollups
    ? (item.seasonCount ?? null)
    : episodes.length > 0
      ? new Set(episodes.map((e) => e.season)).size
      : null;

  const lastGrabbed =
    item.lastGrabbedAt ?? item.downloadHistories?.[0]?.grabbedAt ?? null;
  const totalSize =
    item.totalSizeBytes !== undefined
      ? item.totalSizeBytes != null && item.totalSizeBytes !== 0n
        ? item.totalSizeBytes.toString()
        : null
      : computeTotalSizeBytes(files, episodes);

  return {
    id: item.id,
    tmdb_id: item.tmdbId,
    type: item.type,
    title:
      typeof ov.title === "string" ? ov.title : (localizedTitle ?? item.title),
    sort_title:
      typeof ov.sort_title === "string" ? ov.sort_title : item.sortTitle,
    year: typeof ov.year === "number" ? ov.year : item.year,
    status: item.status,
    airing_state: airingStateOf(item),
    monitored: item.monitored,
    poster_url:
      typeof ov.poster_url === "string" ? ov.poster_url : item.posterUrl,
    // No stored column — a backdrop exists only as an override.
    backdrop_url: typeof ov.backdrop_url === "string" ? ov.backdrop_url : null,
    overview: typeof ov.overview === "string" ? ov.overview : item.overview,
    overrides: ov,
    original_title: item.originalTitle ?? null,
    original_language: item.originalLanguage ?? null,
    search_title: item.searchTitle ?? null,
    search_title_language: item.searchTitleLanguage ?? null,
    digital_release_date: item.digitalReleaseDate?.toISOString() ?? null,
    quality_profile_id: item.qualityProfileId,
    search_attempts: item.searchAttempts,
    last_search_at: item.lastSearchAt?.toISOString() ?? null,
    last_search_outcome:
      (item.lastSearchOutcome as SearchOutcome | null | undefined) ?? null,
    last_search_reason: view.isAdmin ? (item.lastSearchReason ?? null) : null,
    quality_profile: item.qualityProfile
      ? { id: item.qualityProfile.id, name: item.qualityProfile.name }
      : null,
    added_at: item.addedAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
    last_grabbed_at: lastGrabbed?.toISOString() ?? null,
    total_size_bytes: totalSize,
    resolution: bestFile?.resolution ?? null,
    video_codec: bestFile?.videoCodec ?? null,
    hdr_format: bestFile?.hdrFormat ?? null,
    audio_format: bestFile?.audioFormat ?? null,
    duration_secs: bestFile?.durationSecs ?? null,
    language_tags: bestFile?.languageTags ?? [],
    episode_count: episodeCount,
    downloaded_episode_count: downloadedEpisodeCount,
    season_count: seasonCount,
    ...(item.type === "show" && item.monitorNewSeasons !== undefined
      ? { monitor_new_seasons: item.monitorNewSeasons }
      : {}),
  };
}

/**
 * Deliberately does NOT include `episodes`. Episode/season counts come from the
 * persisted rollup columns (library_media.episode_count / …), and the sizes come
 * from library_media.total_size_bytes — both maintained by DB triggers. Adding
 * `episodes` back here re-introduces a per-row fan-out over every episode and
 * every episode file on the library list endpoint.
 */
export const libraryMediaInclude = {
  qualityProfile: { select: { id: true, name: true } },
  titles: { select: { language: true, title: true } },
  files: {
    select: {
      sizeBytes: true,
      resolution: true,
      videoCodec: true,
      hdrFormat: true,
      audioFormat: true,
      durationSecs: true,
      languageTags: true,
    },
  },
} as const;

/** Prisma 8 twin of `libraryMediaInclude`: the same relations and columns. */
export function includeLibraryMedia<C extends LibraryMediaQuery>(c: C) {
  return c
    .include("qualityProfile", (p) => p.select("id", "name"))
    .include("titles", (t) => t.select("language", "title"))
    .include("files", (f) =>
      f.select(
        "sizeBytes",
        "resolution",
        "videoCodec",
        "hdrFormat",
        "audioFormat",
        "durationSecs",
        "languageTags",
      ),
    );
}
