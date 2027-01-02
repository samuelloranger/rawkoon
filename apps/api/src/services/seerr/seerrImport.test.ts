import { beforeEach, describe, expect, it, mock } from "bun:test";
import { camelRow } from "../../../test/mocks/rows";
import { fakeTables, type FakeQuery } from "../../../test/mocks/kysely";
import type { SeerrRequest, SeerrUser } from "./seerrClient";

type Row = Record<string, unknown>;

const state = {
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

let seerrUsers: SeerrUser[] = [];
let seerrRequests: SeerrRequest[] = [];
let watchlists: Record<
  number,
  { tmdbId: number; type: "movie" | "show"; title: string | null }[]
> = {};
let metadata: Record<
  string,
  {
    title: string;
    year: number | null;
    posterUrl: string | null;
    overview: string | null;
    voteAverage: number | null;
    releaseDate: Date | null;
  }
> = {};

const addOrUpdateMock = mock(
  async (opts: { tmdb_id: number; type: string }) => {
    const row = {
      id: state.nextId++,
      tmdbId: opts.tmdb_id,
      type: opts.type,
      title:
        metadata[`${opts.type}:${opts.tmdb_id}`]?.title ??
        `Title ${opts.tmdb_id}`,
      year: metadata[`${opts.type}:${opts.tmdb_id}`]?.year ?? null,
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
  fetchSeerrUsers: async () => seerrUsers,
  fetchSeerrRequests: async () => seerrRequests,
  fetchSeerrVersion: async () => "2.0.0",
  fetchSeerrUserWatchlist: async (_config: unknown, userId: number) =>
    watchlists[userId] ?? [],
  fetchSeerrTitleMetadata: async (
    _config: unknown,
    tmdbId: number,
    type: "movie" | "show",
  ) => {
    const found = metadata[`${type}:${tmdbId}`];
    if (!found) throw new Error("not found");
    return found;
  },
  SeerrUnsupportedError: FakeUnsupportedError,
}));

const { applySeerrImport, previewSeerrImport } = await import("./seerrImport");

const config = { website_url: "http://seerr.test", api_key: "key" };

const user = (id: number, email: string, permissions: number): SeerrUser => ({
  id,
  email,
  displayName: `Seerr ${id}`,
  username: `seerr${id}`,
  permissions,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const request = (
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

beforeEach(() => {
  state.users = [
    {
      id: "rk-viewer",
      email: "viewer@example.com",
      name: "Viewer",
      isAdmin: false,
      seerrUserId: null,
    },
  ];
  state.baAccounts = [];
  state.libraryMedia = [];
  state.mediaRequests = [];
  state.watchlistItems = [];
  state.nextId = 10;
  addOrUpdateMock.mockClear();
  const admin = user(1, "admin@example.com", 2 | 32);
  const viewer = user(2, "viewer@example.com", 32);
  const restricted = user(3, "restricted@example.com", 0);
  seerrUsers = [admin, viewer, restricted];
  seerrRequests = [
    request(100, 100, "movie", 1, viewer),
    request(101, 100, "movie", 1, admin),
    request(102, 200, "show", 2, admin, { seasons: [1, 2] }),
    request(103, 300, "movie", 2, viewer, { mediaStatus: 5 }),
    request(104, 400, "movie", 3, viewer),
  ];
  watchlists = {
    2: [{ tmdbId: 500, type: "movie", title: "Watch me" }],
  };
  metadata = {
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
});

describe("Seerr import", () => {
  it("previews users, request statuses, unmatched titles, differences and watchlists without writing", async () => {
    const preview = await previewSeerrImport(config);
    expect(preview.version).toBe("2.0.0");
    expect(preview.users).toMatchObject({
      total: 3,
      create: 2,
      link: 1,
      linked: 0,
      admins: 1,
      permission_differences: 1,
    });
    expect(
      preview.users.items.find((u) => u.seerr_user_id === 3)
        ?.permission_differences[0],
    ).toContain("read-only");
    expect(preview.requests).toMatchObject({
      total: 3,
      pending: 1,
      approved: 1,
      available: 1,
      skipped_declined: 1,
      merged_duplicates: 1,
      matched_in_library: 0,
      unmatched: 3,
    });
    expect(preview.requests.items.find((r) => r.tmdb_id === 200)?.action).toBe(
      "monitor",
    );
    expect(
      preview.requests.unmatched_titles.map((t) => t.title).sort(),
    ).toEqual(["Approved Show", "Available Movie", "Pending Movie"]);
    expect(preview.watchlists).toMatchObject({ supported: true, total: 1 });
    expect(state.users).toHaveLength(1);
    expect(state.mediaRequests).toHaveLength(0);
    expect(state.watchlistItems).toHaveLength(0);
  });

  it("applies users, requests, monitored approved titles and watchlists, and is idempotent", async () => {
    const first = await applySeerrImport(config);
    expect(first.users).toMatchObject({ created: 2, linked: 1, skipped: 0 });
    expect(first.requests).toMatchObject({
      created: 3,
      updated: 0,
      monitored_added: 1,
      skipped: 0,
    });
    expect(first.watchlists).toMatchObject({
      supported: true,
      imported: 1,
      updated: 0,
      skipped: 0,
    });
    expect(addOrUpdateMock).toHaveBeenCalledTimes(1);
    expect(addOrUpdateMock.mock.calls[0]?.[0]).toMatchObject({
      tmdb_id: 200,
      type: "show",
      seasonChoice: {
        choice: { seasonMode: "pick", seasons: [1, 2] },
        monitorNewSeasons: true,
      },
    });

    const createdAdmin = state.users.find(
      (u) => u.email === "admin@example.com",
    );
    expect(createdAdmin).toMatchObject({
      isAdmin: true,
      seerrUserId: 1,
    });
    expect(state.baAccounts).toHaveLength(2);
    expect(
      state.users.find((u) => u.email === "viewer@example.com"),
    ).toMatchObject({ id: "rk-viewer", seerrUserId: 2 });

    const byTmdb = new Map(state.mediaRequests.map((r) => [r.tmdbId, r]));
    expect(byTmdb.get(100)).toMatchObject({
      status: "pending",
      requestedById: "rk-viewer",
      title: "Pending Movie",
    });
    expect(byTmdb.get(200)).toMatchObject({
      status: "approved",
      libraryMediaId: expect.any(Number),
      requestedById: createdAdmin?.id,
      seasons: [1, 2],
    });
    expect(byTmdb.get(300)).toMatchObject({
      status: "available",
      requestedById: "rk-viewer",
    });
    expect(state.libraryMedia).toHaveLength(1);
    expect(state.watchlistItems).toHaveLength(1);
    expect(state.watchlistItems[0]).toMatchObject({
      userId: "rk-viewer",
      tmdbId: 500,
      mediaType: "movie",
      title: "Watch me",
    });

    const second = await applySeerrImport(config);
    expect(second.users).toMatchObject({ created: 0, linked: 0, skipped: 3 });
    expect(second.requests).toMatchObject({
      created: 0,
      updated: 3,
      monitored_added: 0,
      skipped: 0,
    });
    expect(second.watchlists).toMatchObject({
      supported: true,
      imported: 0,
      updated: 1,
      skipped: 0,
    });
    expect(state.users).toHaveLength(3);
    expect(state.mediaRequests).toHaveLength(3);
    expect(state.watchlistItems).toHaveLength(1);
    expect(state.libraryMedia).toHaveLength(1);
    expect(addOrUpdateMock).toHaveBeenCalledTimes(1);
  });
});
