import { db } from "@rawkoon/api/db/kysely";
import type { SeerrIntegrationConfig } from "@rawkoon/api/utils/integrations/types";
import {
  fetchSeerrRequests,
  fetchSeerrTitleMetadata,
  fetchSeerrUserWatchlist,
  fetchSeerrUsers,
  fetchSeerrVersion,
  SeerrUnsupportedError,
  type SeerrRequest,
  type SeerrTitleMetadata,
  type SeerrUser,
} from "@rawkoon/api/services/seerr/seerrClient";

// Overseerr / Seerr permission bits (server/lib/permissions.ts).
const PERM_ADMIN = 2;
const PERM_MANAGE_SETTINGS = 4;
const PERM_MANAGE_USERS = 8;
const PERM_MANAGE_REQUESTS = 16;
const PERM_REQUEST = 32;
const PERM_AUTO_APPROVE = 128;
const PERM_AUTO_APPROVE_MOVIE = 256;
const PERM_AUTO_APPROVE_TV = 512;
const PERM_REQUEST_4K = 1024;
const PERM_AUTO_APPROVE_4K = 32768;
const PERM_AUTO_APPROVE_4K_MOVIE = 65536;
const PERM_AUTO_APPROVE_4K_TV = 131072;
const PERM_REQUEST_MOVIE = 262144;
const PERM_REQUEST_TV = 524288;
const PERM_MANAGE_ISSUES = 1048576;
const PERM_AUTO_REQUEST = 8388608;
const PERM_AUTO_REQUEST_MOVIE = 16777216;
const PERM_AUTO_REQUEST_TV = 33554432;

export const REQUEST_PENDING = 1;
const REQUEST_APPROVED = 2;
const REQUEST_COMPLETED = 5;
const MEDIA_AVAILABLE = 5;

export type RequestStatus = "pending" | "approved" | "available";

const STATUS_RANK: Record<RequestStatus, number> = {
  pending: 0,
  approved: 1,
  available: 2,
};

export type RawkoonUserRow = {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean | null;
  seerrUserId: number | null;
};

export type LibraryRow = {
  id: number;
  tmdbId: number;
  type: string;
  title: string;
  year: number | null;
  posterUrl: string | null;
  status: string;
  monitored: boolean;
};

export type RequestRow = {
  id: number;
  tmdbId: number | null;
  type: string;
  title: string;
  year: number | null;
  posterUrl: string | null;
  status: string;
  requestedById: string;
  qualityProfileId: number | null;
  libraryMediaId: number | null;
  seasons: number[];
  seasonMode: string | null;
};

export type PlannedUser = {
  seerr: SeerrUser;
  action: "create" | "link" | "linked" | "conflict";
  rawkoonUserId: string | null;
  mappedIsAdmin: boolean;
  permissionDifferences: string[];
  linkConflict: boolean;
};

export type PlannedRequest = {
  requestIds: number[];
  tmdbId: number;
  type: "movie" | "show";
  title: string;
  year: number | null;
  posterUrl: string | null;
  status: RequestStatus;
  requester: {
    seerrUserId: number;
    email: string;
    displayName: string;
  } | null;
  seasons: number[];
  createdAt: string | null;
  updatedAt: string | null;
  inLibrary: LibraryRow | null;
  existingRequest: RequestRow | null;
  action: "create" | "update" | "monitor" | "skip";
};

export type PlannedWatchlist = {
  seerrUserId: number;
  items: { tmdbId: number; type: "movie" | "show"; title: string | null }[];
};

export type Plan = {
  version: string | null;
  users: PlannedUser[];
  requests: PlannedRequest[];
  skippedDeclined: number;
  skipped4k: number;
  mergedDuplicates: number;
  watchlistsSupported: boolean;
  watchlists: PlannedWatchlist[];
};

export function parseDate(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function requestStatus(request: SeerrRequest): RequestStatus | null {
  if (
    request.status === REQUEST_COMPLETED ||
    request.mediaStatus === MEDIA_AVAILABLE
  ) {
    return "available";
  }
  if (request.status === REQUEST_APPROVED) return "approved";
  if (request.status === REQUEST_PENDING) return "pending";
  return null;
}

export function higherStatus(
  a: RequestStatus,
  b: RequestStatus,
): RequestStatus {
  return STATUS_RANK[a] >= STATUS_RANK[b] ? a : b;
}

export function permissionDifferences(
  seerr: SeerrUser,
  existingAdmin: boolean | null | undefined,
): string[] {
  const p = seerr.permissions;
  const isAdmin = (p & PERM_ADMIN) !== 0;
  const differences: string[] = [];
  if (existingAdmin != null && Boolean(existingAdmin) !== isAdmin) {
    differences.push(
      isAdmin
        ? "Seerr admin; this existing Rawkoon account keeps its current role."
        : "Rawkoon admin; the Seerr account is not an admin.",
    );
  }
  if (isAdmin) return differences;
  const canRequest =
    (p & PERM_REQUEST) !== 0 ||
    (p & PERM_REQUEST_MOVIE) !== 0 ||
    (p & PERM_REQUEST_TV) !== 0;
  if (!canRequest) {
    differences.push(
      "Cannot request titles in Seerr; Rawkoon has no read-only role, so this user will be able to request.",
    );
  }
  const autoApprove =
    p &
    (PERM_AUTO_APPROVE |
      PERM_AUTO_APPROVE_MOVIE |
      PERM_AUTO_APPROVE_TV |
      PERM_AUTO_APPROVE_4K |
      PERM_AUTO_APPROVE_4K_MOVIE |
      PERM_AUTO_APPROVE_4K_TV |
      PERM_AUTO_REQUEST |
      PERM_AUTO_REQUEST_MOVIE |
      PERM_AUTO_REQUEST_TV);
  if (autoApprove) {
    differences.push(
      "Auto-approval permissions have no Rawkoon equivalent; requests will need approval.",
    );
  }
  if (
    p &
    (PERM_MANAGE_SETTINGS |
      PERM_MANAGE_USERS |
      PERM_MANAGE_REQUESTS |
      PERM_MANAGE_ISSUES)
  ) {
    differences.push(
      "Seerr management permissions have no Rawkoon equivalent.",
    );
  }
  if (p & PERM_REQUEST_4K) {
    differences.push("4K request permissions have no Rawkoon equivalent.");
  }
  return differences;
}

function fallbackMetadata(
  tmdbId: number,
  title?: string | null,
): SeerrTitleMetadata {
  return {
    title: title?.trim() || `TMDB #${tmdbId}`,
    year: null,
    posterUrl: null,
    overview: null,
    voteAverage: null,
    releaseDate: null,
  };
}

export function createMetadataResolver(config: SeerrIntegrationConfig) {
  const cache = new Map<string, SeerrTitleMetadata>();
  return async (
    tmdbId: number,
    type: "movie" | "show",
    fallbackTitle?: string | null,
  ): Promise<SeerrTitleMetadata> => {
    const key = `${type}:${tmdbId}`;
    const cached = cache.get(key);
    if (cached) return cached;
    let metadata: SeerrTitleMetadata;
    try {
      metadata = await fetchSeerrTitleMetadata(config, tmdbId, type);
    } catch {
      metadata = fallbackMetadata(tmdbId, fallbackTitle);
    }
    cache.set(key, metadata);
    return metadata;
  };
}

export function groupRequests(requests: SeerrRequest[]): {
  groups: Map<string, SeerrRequest[]>;
  skippedDeclined: number;
  skipped4k: number;
  mergedDuplicates: number;
} {
  const groups = new Map<string, SeerrRequest[]>();
  let skippedDeclined = 0;
  let skipped4k = 0;
  let mappedCount = 0;
  for (const request of requests) {
    if (request.is4k) {
      skipped4k++;
      continue;
    }
    if (!requestStatus(request)) {
      skippedDeclined++;
      continue;
    }
    const key = `${request.type}:${request.tmdbId}`;
    const list = groups.get(key);
    if (list) list.push(request);
    else groups.set(key, [request]);
    mappedCount++;
  }
  return {
    groups,
    skippedDeclined,
    skipped4k,
    mergedDuplicates: Math.max(0, mappedCount - groups.size),
  };
}

export async function loadPlan(config: SeerrIntegrationConfig): Promise<Plan> {
  const [seerrUsers, seerrRequests, version] = await Promise.all([
    fetchSeerrUsers(config),
    fetchSeerrRequests(config),
    fetchSeerrVersion(config).catch(() => null),
  ]);

  const [rawkoonUsers, libraryRows, requestRows] = await Promise.all([
    db
      .selectFrom("users")
      .select(["id", "email", "name", "isAdmin", "seerrUserId"])
      .execute(),
    db
      .selectFrom("libraryMedia")
      .select([
        "id",
        "tmdbId",
        "type",
        "title",
        "year",
        "posterUrl",
        "status",
        "monitored",
      ])
      .execute(),
    db
      .selectFrom("mediaRequests")
      .select([
        "id",
        "tmdbId",
        "type",
        "title",
        "year",
        "posterUrl",
        "status",
        "requestedById",
        "qualityProfileId",
        "libraryMediaId",
        "seasons",
        "seasonMode",
      ])
      .where("tmdbId", "is not", null)
      .execute(),
  ]);

  const userBySeerrId = new Map<number, RawkoonUserRow>();
  const userByEmail = new Map<string, RawkoonUserRow>();
  for (const row of rawkoonUsers) {
    if (row.seerrUserId != null) userBySeerrId.set(row.seerrUserId, row);
    userByEmail.set(row.email.toLowerCase(), row);
  }

  const seenSeerrIds = new Set<number>();
  const users: PlannedUser[] = [];
  for (const seerr of seerrUsers) {
    if (seenSeerrIds.has(seerr.id)) continue;
    seenSeerrIds.add(seerr.id);
    const bySeerr = userBySeerrId.get(seerr.id);
    const byEmail = userByEmail.get(seerr.email.toLowerCase());
    const existing = bySeerr ?? byEmail ?? null;
    const linkConflict =
      byEmail != null &&
      byEmail.seerrUserId != null &&
      byEmail.seerrUserId !== seerr.id;
    const action: PlannedUser["action"] = bySeerr
      ? "linked"
      : linkConflict
        ? "conflict"
        : byEmail
          ? "link"
          : "create";
    const permissionDiffs = permissionDifferences(
      seerr,
      existing ? existing.isAdmin : null,
    );
    if (linkConflict && byEmail) {
      permissionDiffs.push(
        `Email matches Rawkoon account already linked to Seerr user ${byEmail.seerrUserId}; this user and their imported data will be skipped.`,
      );
    }
    users.push({
      seerr,
      action,
      rawkoonUserId: action === "conflict" ? null : (existing?.id ?? null),
      mappedIsAdmin: (seerr.permissions & PERM_ADMIN) !== 0,
      permissionDifferences: permissionDiffs,
      linkConflict,
    });
  }

  const libraryByKey = new Map<string, LibraryRow>();
  for (const row of libraryRows) {
    libraryByKey.set(`${row.type}:${row.tmdbId}`, row);
  }
  const requestByKey = new Map<string, RequestRow>();
  for (const row of requestRows) {
    if (row.tmdbId == null) continue;
    requestByKey.set(`${row.type}:${row.tmdbId}`, row);
  }

  const { groups, skippedDeclined, skipped4k, mergedDuplicates } =
    groupRequests(seerrRequests);
  const conflictedSeerrIds = new Set(
    users.filter((u) => u.action === "conflict").map((u) => u.seerr.id),
  );
  const resolveMetadata = createMetadataResolver(config);
  const requests: PlannedRequest[] = [];

  for (const [key, group] of groups) {
    const first = group[0];
    if (!first) continue;
    const type = first.type;
    const tmdbId = first.tmdbId;
    let status: RequestStatus = "pending";
    for (const request of group) {
      const mapped = requestStatus(request);
      if (mapped) status = higherStatus(status, mapped);
    }
    const representative =
      group.find((request) => requestStatus(request) === status) ?? first;
    const requester = representative.requestedBy;
    let seasons = new Set<number>();
    for (const request of group) {
      for (const season of request.seasons) seasons.add(season);
    }
    const sortedSeasons = [...seasons].sort((a, b) => a - b);
    const createdAt =
      group
        .map((r) => r.createdAt)
        .filter((v): v is string => Boolean(v))
        .sort()[0] ?? null;
    const updatedAt =
      group
        .map((r) => r.updatedAt)
        .filter((v): v is string => Boolean(v))
        .sort()
        .at(-1) ?? null;
    const inLibrary = libraryByKey.get(key) ?? null;
    const existingRequest = requestByKey.get(key) ?? null;

    let metadata: SeerrTitleMetadata;
    if (inLibrary) {
      metadata = {
        title: inLibrary.title,
        year: inLibrary.year,
        posterUrl: inLibrary.posterUrl,
        overview: null,
        voteAverage: null,
        releaseDate: null,
      };
    } else if (existingRequest) {
      metadata = {
        title: existingRequest.title,
        year: existingRequest.year,
        posterUrl: existingRequest.posterUrl,
        overview: null,
        voteAverage: null,
        releaseDate: null,
      };
    } else {
      metadata = await resolveMetadata(tmdbId, type);
    }

    let action: PlannedRequest["action"];
    if (!requester || conflictedSeerrIds.has(requester.id)) action = "skip";
    else if (existingRequest) action = "update";
    else if (!inLibrary && (status === "approved" || status === "available")) {
      action = "monitor";
    } else action = "create";

    requests.push({
      requestIds: group.map((request) => request.id).sort((a, b) => a - b),
      tmdbId,
      type,
      title: metadata.title,
      year: metadata.year,
      posterUrl: metadata.posterUrl,
      status,
      requester: requester
        ? {
            seerrUserId: requester.id,
            email: requester.email,
            displayName: requester.displayName,
          }
        : null,
      seasons: sortedSeasons,
      createdAt,
      updatedAt,
      inLibrary,
      existingRequest,
      action,
    });
  }

  const watchlists: PlannedWatchlist[] = [];
  let watchlistsSupported = true;
  for (const user of users) {
    if (user.action === "conflict") continue;
    try {
      const items = await fetchSeerrUserWatchlist(config, user.seerr.id);
      watchlists.push({ seerrUserId: user.seerr.id, items });
    } catch (error) {
      if (error instanceof SeerrUnsupportedError) {
        watchlistsSupported = false;
        watchlists.length = 0;
        break;
      }
      throw error;
    }
  }

  return {
    version,
    users,
    requests,
    skippedDeclined,
    skipped4k,
    mergedDuplicates,
    watchlistsSupported,
    watchlists,
  };
}
