import { mock } from "bun:test";
import { camelRow } from "../mocks/rows";
import { fakeTables, type FakeQuery } from "../mocks/kysely";
import type {
  SeerrRequest,
  SeerrUser,
} from "../../src/services/seerr/seerrClient";

type Row = Record<string, unknown>;

export const state = {
  users: [] as Row[],
  baAccounts: [] as Row[],
  libraryMedia: [] as Row[],
  mediaRequests: [] as Row[],
  watchlistItems: [] as Row[],
  mediaSettings: [
    { id: 1, defaultMovieQualityProfileId: 1, defaultShowQualityProfileId: 1 },
  ],
  qualityProfiles: [{ id: 1 }],
  nextId: 1,
};

export const seerrEnv = {
  users: [] as SeerrUser[],
  requests: [] as SeerrRequest[],
  watchlists: {} as Record<
    number,
    { tmdbId: number; type: "movie" | "show"; title: string | null }[]
  >,
  watchlistFailures: new Set<number>(),
  blocklistItems: [] as {
    tmdbId: number;
    type: "movie" | "show";
    title: string | null;
  }[],
  blocklistFailure: null as Error | null,
  metadata: {} as Record<
    string,
    {
      title: string;
      year: number | null;
      posterUrl: string | null;
      overview: string | null;
      voteAverage: number | null;
      releaseDate: Date | null;
    }
  >,
};

export const addOrUpdateMock = mock(
  async (opts: { tmdb_id: number; type: string }) => {
    const row = {
      id: state.nextId++,
      tmdbId: opts.tmdb_id,
      type: opts.type,
      title:
        seerrEnv.metadata[`${opts.type}:${opts.tmdb_id}`]?.title ??
        `Title ${opts.tmdb_id}`,
      year: seerrEnv.metadata[`${opts.type}:${opts.tmdb_id}`]?.year ?? null,
      posterUrl: null,
      status: "wanted",
      monitored: true,
    };
    state.libraryMedia.push(row);
    return row;
  },
);

function valuesOf(q: FakeQuery): Row {
  return camelRow(q.values) as Row;
}

function updateRow(
  collection: Row[],
  where: Record<string, unknown>,
  values: Row,
) {
  const row = collection.find((candidate) => {
    if (where.id !== undefined && candidate.id !== where.id) return false;
    if (
      where.seerr_user_id !== undefined &&
      candidate.seerrUserId !== where.seerr_user_id
    ) {
      return false;
    }
    return true;
  });
  if (!row) return null;
  Object.assign(row, values);
  return row;
}

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select users": (q) => {
      if (q.where.email !== undefined) {
        return state.users.find((u) => u.email === q.where.email) ?? null;
      }
      if (q.where.id !== undefined) {
        return state.users.find((u) => u.id === q.where.id) ?? null;
      }
      return state.users;
    },
    "insert users": (q) => {
      const row = valuesOf(q);
      state.users.push(row);
      return row;
    },
    "insert ba_accounts": (q) => {
      state.baAccounts.push(valuesOf(q));
      return valuesOf(q);
    },
    "update users": (q) => updateRow(state.users, q.where, valuesOf(q)) ?? {},
    "select library_media": (q) => {
      if (q.where.id !== undefined) {
        return state.libraryMedia.find((r) => r.id === q.where.id) ?? null;
      }
      return state.libraryMedia;
    },
    "update library_media": (q) => {
      const id = q.where.id;
      const row = state.libraryMedia.find((r) => r.id === id);
      if (row) Object.assign(row, valuesOf(q));
      return row ?? {};
    },
    "select media_requests": () => state.mediaRequests,
    "insert media_requests": (q) => {
      const row = { ...valuesOf(q), id: state.nextId++ };
      state.mediaRequests.push(row);
      return row;
    },
    "update media_requests": (q) => {
      const row = state.mediaRequests.find((r) => r.id === q.where.id);
      if (row) Object.assign(row, valuesOf(q));
      return row ?? {};
    },
    "select media_settings": () => state.mediaSettings[0] ?? null,
    "select quality_profiles": () => state.qualityProfiles,
    "select watchlist_items": (q) => {
      const ids = q.where["user_id in"];
      if (Array.isArray(ids)) {
        return state.watchlistItems.filter((r) => ids.includes(r.userId));
      }
      return state.watchlistItems;
    },
    "insert watchlist_items": (q) => {
      const values = valuesOf(q);
      const existing = state.watchlistItems.find(
        (r) =>
          r.userId === values.userId &&
          r.tmdbId === values.tmdbId &&
          r.mediaType === values.mediaType,
      );
      if (existing) return existing;
      const row = { ...values, id: state.nextId++ };
      state.watchlistItems.push(row);
      return row;
    },
  }).db,
}));

mock.module("@rawkoon/api/services/libraryFromTmdb", () => ({
  addOrUpdateLibraryFromTmdb: addOrUpdateMock,
}));

mock.module("@rawkoon/api/utils/medias/tmdbRegion", () => ({
  getGlobalTmdbRegion: async () => "US",
}));

mock.module("@rawkoon/api/utils/password", () => ({
  hashPassword: async () => "$argon2id$test",
}));

class FakeUnsupportedError extends Error {}

mock.module("@rawkoon/api/services/seerr/seerrClient", () => ({
  fetchSeerrUsers: async () => seerrEnv.users,
  fetchSeerrRequests: async () => seerrEnv.requests,
  fetchSeerrVersion: async () => "2.0.0",
  fetchSeerrBlocklist: async () => {
    if (seerrEnv.blocklistFailure) throw seerrEnv.blocklistFailure;
    return seerrEnv.blocklistItems;
  },
  fetchSeerrUserWatchlist: async (_config: unknown, userId: number) => {
    if (seerrEnv.watchlistFailures.has(userId)) throw new Error("HTTP 500");
    return seerrEnv.watchlists[userId] ?? [];
  },
  fetchSeerrTitleMetadata: async (
    _config: unknown,
    tmdbId: number,
    type: "movie" | "show",
  ) => {
    const found = seerrEnv.metadata[`${type}:${tmdbId}`];
    if (!found) throw new Error("not found");
    return found;
  },
  SeerrUnsupportedError: FakeUnsupportedError,
}));

export const { applySeerrImport, previewSeerrImport } = await import(
  "../../src/services/seerr/seerrImport"
);

export const config = { website_url: "http://seerr.test", api_key: "key" };

export const user = (
  id: number,
  email: string,
  permissions: number,
): SeerrUser => ({
  id,
  email,
  displayName: `Seerr ${id}`,
  username: `seerr${id}`,
  permissions,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

export const request = (
  id: number,
  tmdbId: number,
  type: "movie" | "show",
  status: number,
  requester: SeerrUser,
  overrides: Partial<SeerrRequest> = {},
): SeerrRequest => ({
  id,
  status,
  is4k: false,
  tmdbId,
  type,
  mediaStatus: null,
  requestedBy: {
    id: requester.id,
    email: requester.email,
    displayName: requester.displayName,
  },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  seasons: [],
  ...overrides,
});

export function resetSeerrImportHarness() {
  state.users = [
    {
      id: "rk-viewer",
      email: "viewer@example.com",
      name: "Viewer",
      isAdmin: false,
      seerrUserId: null,
    },
    {
      id: "rk-other",
      email: "conflict@example.com",
      name: "Other",
      isAdmin: false,
      seerrUserId: 99,
    },
  ];
  state.baAccounts = [];
  state.libraryMedia = [];
  state.mediaRequests = [
    {
      id: 1,
      tmdbId: 800,
      type: "show",
      title: "Native Show",
      year: 2024,
      posterUrl: null,
      status: "pending",
      requestedById: "rk-original",
      qualityProfileId: null,
      libraryMediaId: null,
      seasons: [1],
      seasonMode: "pick",
    },
  ];
  state.watchlistItems = [];
  state.nextId = 10;
  addOrUpdateMock.mockClear();
  const admin = user(1, "admin@example.com", 2 | 32);
  const viewer = user(2, "viewer@example.com", 32);
  const restricted = user(3, "restricted@example.com", 0);
  const conflict = user(4, "conflict@example.com", 32);
  seerrEnv.users = [admin, viewer, restricted, conflict];
  seerrEnv.requests = [
    request(100, 100, "movie", 1, viewer),
    request(101, 100, "movie", 1, admin),
    request(102, 200, "show", 2, admin, { seasons: [1, 2] }),
    request(103, 300, "movie", 2, viewer, { mediaStatus: 5 }),
    request(104, 400, "movie", 3, viewer),
    request(105, 600, "movie", 1, conflict),
    request(106, 700, "movie", 1, viewer, { is4k: true }),
    request(107, 800, "show", 2, admin, { seasons: [2] }),
  ];
  seerrEnv.watchlists = {
    2: [{ tmdbId: 500, type: "movie", title: "Watch me" }],
    4: [{ tmdbId: 501, type: "movie", title: "Conflict watch" }],
  };
  seerrEnv.watchlistFailures = new Set();
  seerrEnv.blocklistItems = [];
  seerrEnv.blocklistFailure = null;
  seerrEnv.metadata = {
    "movie:100": {
      title: "Pending Movie",
      year: 2020,
      posterUrl: "poster-100",
      overview: null,
      voteAverage: null,
      releaseDate: null,
    },
    "show:200": {
      title: "Approved Show",
      year: 2021,
      posterUrl: "poster-200",
      overview: null,
      voteAverage: null,
      releaseDate: null,
    },
    "movie:300": {
      title: "Available Movie",
      year: 2022,
      posterUrl: "poster-300",
      overview: null,
      voteAverage: null,
      releaseDate: null,
    },
    "movie:500": {
      title: "Watch me",
      year: 2023,
      posterUrl: "poster-500",
      overview: "Watch overview",
      voteAverage: 8,
      releaseDate: new Date("2023-06-01T00:00:00.000Z"),
    },
  };
}
