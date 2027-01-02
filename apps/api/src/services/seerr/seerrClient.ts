import type { SeerrIntegrationConfig } from "@rawkoon/api/utils/integrations/types";
import { HttpStatusError } from "@rawkoon/api/utils/describeError";

const REQUEST_TIMEOUT_MS = 15_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 1000;
const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/w342";

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function stringField(
  record: UnknownRecord | null,
  ...keys: string[]
): string | null {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function numberField(
  record: UnknownRecord | null,
  ...keys: string[]
): number | null {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function mediaTypeOf(value: unknown): "movie" | "show" | null {
  if (value === "movie") return "movie";
  if (value === "tv" || value === "show") return "show";
  return null;
}

function requestedSeasons(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  for (const entry of value) {
    const season = asRecord(entry)
      ? numberField(entry, "seasonNumber", "season", "number")
      : typeof entry === "number"
        ? entry
        : null;
    // Season 0 is specials: kept in the request data rather than dropped silently.
    if (season != null && Number.isInteger(season) && season >= 0) {
      seen.add(season);
    }
  }
  return [...seen].sort((a, b) => a - b);
}

export interface SeerrUser {
  id: number;
  email: string;
  displayName: string;
  username: string | null;
  permissions: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface SeerrRequest {
  id: number;
  status: number;
  is4k: boolean;
  tmdbId: number;
  type: "movie" | "show";
  mediaStatus: number | null;
  requestedBy: {
    id: number;
    email: string;
    displayName: string;
  } | null;
  createdAt: string | null;
  updatedAt: string | null;
  seasons: number[];
}

export interface SeerrWatchlistItem {
  tmdbId: number;
  type: "movie" | "show";
  title: string | null;
}

export interface SeerrBlocklistItem {
  tmdbId: number;
  type: "movie" | "show";
  title: string | null;
}

export interface SeerrTitleMetadata {
  title: string;
  year: number | null;
  posterUrl: string | null;
  overview: string | null;
  voteAverage: number | null;
  releaseDate: Date | null;
}

export class SeerrUnsupportedError extends Error {
  constructor(path: string) {
    super(`Seerr has no ${path} endpoint`);
    this.name = "SeerrUnsupportedError";
  }
}

async function seerrApi<T>(
  config: SeerrIntegrationConfig,
  path: string,
  query?: Record<string, string | number>,
): Promise<T> {
  const url = new URL(
    `${config.website_url}/api/v1/${path.replace(/^\/+/, "")}`,
  );
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, String(value));
    }
  }
  const res = await fetch(url.toString(), {
    headers: {
      "X-Api-Key": config.api_key,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new HttpStatusError(res.status);
  return (await res.json()) as T;
}

/** Authenticated cheap probe: `/auth/me` rejects a bad API key with 403. */
export async function probeSeerr(
  config: SeerrIntegrationConfig,
): Promise<void> {
  const me = asRecord(await seerrApi<unknown>(config, "auth/me"));
  if (!me || numberField(me, "id") == null) {
    throw new Error("Seerr answered without a user");
  }
}

export async function fetchSeerrVersion(
  config: SeerrIntegrationConfig,
): Promise<string | null> {
  const status = asRecord(await seerrApi<unknown>(config, "status"));
  return status ? stringField(status, "version") : null;
}

function parseUser(value: unknown): SeerrUser | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const id = numberField(raw, "id");
  if (id == null) return null;
  // An empty email must not drop the user silently: the plan gives them a
  // placeholder address and names the gap in the preview warnings.
  const email = stringField(raw, "email") ?? "";
  const username = stringField(
    raw,
    "username",
    "plexUsername",
    "jellyfinUsername",
  );
  const displayName =
    stringField(
      raw,
      "displayName",
      "username",
      "plexUsername",
      "jellyfinUsername",
    ) ??
    (email || `Seerr user ${id}`);
  return {
    id,
    email,
    displayName,
    username,
    permissions: numberField(raw, "permissions") ?? 0,
    createdAt: stringField(raw, "createdAt"),
    updatedAt: stringField(raw, "updatedAt"),
  };
}

export async function fetchSeerrUsers(
  config: SeerrIntegrationConfig,
): Promise<SeerrUser[]> {
  const users: SeerrUser[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const skip = page * PAGE_SIZE;
    const rawBody = await seerrApi<unknown>(config, "user", {
      take: PAGE_SIZE,
      skip,
    });
    if (Array.isArray(rawBody)) {
      for (const entry of rawBody) {
        const user = parseUser(entry);
        if (user) users.push(user);
      }
      break;
    }
    const body = asRecord(rawBody);
    const results = Array.isArray(body?.results) ? body.results : [];
    for (const entry of results) {
      const user = parseUser(entry);
      if (user) users.push(user);
    }
    const info = asRecord(body?.pageInfo);
    const total = numberField(info, "results");
    if (
      results.length < PAGE_SIZE ||
      (total != null && skip + results.length >= total)
    ) {
      break;
    }
  }
  return users;
}

function parseRequest(value: unknown): SeerrRequest | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const id = numberField(raw, "id");
  const status = numberField(raw, "status");
  if (id == null || status == null) return null;
  const media = asRecord(raw.media);
  const tmdbId = numberField(media, "tmdbId");
  const type =
    mediaTypeOf(media?.mediaType) ??
    mediaTypeOf(raw.mediaType) ??
    mediaTypeOf(raw.type);
  if (tmdbId == null || !type) return null;
  const requestedByRaw = asRecord(raw.requestedBy);
  const requesterId = requestedByRaw ? numberField(requestedByRaw, "id") : null;
  const email = requestedByRaw ? stringField(requestedByRaw, "email") : null;
  const requestedBy =
    requestedByRaw && requesterId != null
      ? {
          id: requesterId,
          email: email ?? "",
          displayName:
            stringField(
              requestedByRaw,
              "displayName",
              "username",
              "plexUsername",
              "jellyfinUsername",
            ) ??
            email ??
            `Seerr user ${requesterId}`,
        }
      : null;
  const is4k = raw.is4k === true;
  return {
    id,
    status,
    is4k,
    tmdbId,
    type,
    mediaStatus: media
      ? is4k
        ? (numberField(media, "status4k") ?? numberField(media, "status"))
        : numberField(media, "status")
      : null,
    requestedBy,
    createdAt: stringField(raw, "createdAt"),
    updatedAt: stringField(raw, "updatedAt"),
    seasons: requestedSeasons(raw.seasons),
  };
}

export async function fetchSeerrRequests(
  config: SeerrIntegrationConfig,
): Promise<SeerrRequest[]> {
  const requests: SeerrRequest[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const skip = page * PAGE_SIZE;
    const rawBody = await seerrApi<unknown>(config, "request", {
      take: PAGE_SIZE,
      skip,
      filter: "all",
    });
    if (Array.isArray(rawBody)) {
      for (const entry of rawBody) {
        const request = parseRequest(entry);
        if (request) requests.push(request);
      }
      break;
    }
    const body = asRecord(rawBody);
    const results = Array.isArray(body?.results) ? body.results : [];
    for (const entry of results) {
      const request = parseRequest(entry);
      if (request) requests.push(request);
    }
    const info = asRecord(body?.pageInfo);
    const total = numberField(info, "results");
    if (
      results.length < PAGE_SIZE ||
      (total != null && skip + results.length >= total)
    ) {
      break;
    }
  }
  return requests;
}

function parseBlocklistItem(value: unknown): SeerrBlocklistItem | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const media = asRecord(raw.media);
  const tmdbId = numberField(raw, "tmdbId") ?? numberField(media, "tmdbId");
  const type =
    mediaTypeOf(raw.mediaType) ??
    mediaTypeOf(raw.type) ??
    mediaTypeOf(media?.mediaType);
  if (tmdbId == null || !type) return null;
  return {
    tmdbId,
    type,
    title: stringField(raw, "title", "name"),
  };
}

/**
 * Seerr's `/request?filter=all` hides media whose status is BLOCKLISTED, so
 * read the blocklist separately to report titles the request import cannot see.
 */
export async function fetchSeerrBlocklist(
  config: SeerrIntegrationConfig,
): Promise<SeerrBlocklistItem[]> {
  const items: SeerrBlocklistItem[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const skip = page * PAGE_SIZE;
    const rawBody = await seerrApi<unknown>(config, "blocklist", {
      take: PAGE_SIZE,
      skip,
      filter: "all",
    });
    const body = asRecord(rawBody);
    const results = Array.isArray(body?.results) ? body.results : [];
    for (const entry of results) {
      const item = parseBlocklistItem(entry);
      if (item) items.push(item);
    }
    const info = asRecord(body?.pageInfo);
    const total = numberField(info, "results");
    if (
      results.length < PAGE_SIZE ||
      (total != null && skip + results.length >= total)
    ) {
      break;
    }
  }
  return items;
}

function parseWatchlistItem(value: unknown): SeerrWatchlistItem | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const media = asRecord(raw.media);
  const tmdbId = numberField(raw, "tmdbId") ?? numberField(media, "tmdbId");
  const type =
    mediaTypeOf(raw.type) ??
    mediaTypeOf(raw.mediaType) ??
    mediaTypeOf(media?.mediaType);
  if (tmdbId == null || !type) return null;
  return {
    tmdbId,
    type,
    title: stringField(raw, "title", "name"),
  };
}

/**
 * A user's watchlist on instances that expose it. Older Seerr builds answer 404
 * (or deny the route), which reads as "not supported" rather than an error.
 */
export async function fetchSeerrUserWatchlist(
  config: SeerrIntegrationConfig,
  userId: number,
): Promise<SeerrWatchlistItem[]> {
  const items: SeerrWatchlistItem[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    let body: UnknownRecord | null;
    try {
      body = asRecord(
        await seerrApi<unknown>(config, `user/${userId}/watchlist`, {
          page,
        }),
      );
    } catch (error) {
      if (
        error instanceof HttpStatusError &&
        (error.status === 404 || error.status === 403)
      ) {
        if (page === 1) throw new SeerrUnsupportedError("watchlist");
        break;
      }
      throw error;
    }
    const results = Array.isArray(body?.results) ? body.results : [];
    for (const entry of results) {
      const item = parseWatchlistItem(entry);
      if (item) items.push(item);
    }
    const totalPages = numberField(body ?? {}, "totalPages");
    if (results.length === 0 || totalPages == null || page >= totalPages) {
      break;
    }
  }
  return items;
}

function posterUrlOf(value: string | null): string | null {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  return `${TMDB_IMAGE_BASE}${value.startsWith("/") ? "" : "/"}${value}`;
}

/** Title metadata from Seerr's TMDB proxy; joined with store URLs and dates. */
export async function fetchSeerrTitleMetadata(
  config: SeerrIntegrationConfig,
  tmdbId: number,
  type: "movie" | "show",
): Promise<SeerrTitleMetadata> {
  const raw = asRecord(
    await seerrApi<unknown>(
      config,
      `${type === "movie" ? "movie" : "tv"}/${tmdbId}`,
    ),
  );
  if (!raw) throw new Error("Seerr returned no title metadata");
  const title = stringField(raw, "title", "name") ?? `TMDB #${tmdbId}`;
  const dateText = stringField(raw, "releaseDate", "firstAirDate", "airDate");
  const releaseDate = dateText ? new Date(dateText) : null;
  const validDate =
    releaseDate && !Number.isNaN(releaseDate.getTime()) ? releaseDate : null;
  const year = validDate ? Number(dateText!.slice(0, 4)) : null;
  return {
    title,
    year: year && Number.isFinite(year) ? year : null,
    posterUrl: posterUrlOf(stringField(raw, "posterPath", "poster_path")),
    overview: stringField(raw, "overview"),
    voteAverage: numberField(raw, "voteAverage", "vote_average") ?? null,
    releaseDate: validDate,
  };
}
