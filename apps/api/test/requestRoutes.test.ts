/**
 * Route tests for /api/requests — isolated prisma + auth stubs (see custom-formats).
 */
import { describe, it, expect, beforeEach, mock, afterAll } from "bun:test";
import { dbModule } from "./mocks/prisma";
import { fakeTables } from "./mocks/kysely";

const EPOCH = new Date("2026-06-19T00:00:00Z");

type FakeUser = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  isAdmin: boolean | null;
  locale: string | null;
  lastLogin: Date | null;
  createdAt: Date | null;
  lastActivity: Date | null;
  avatarUrl: string | null;
  navPosition: string | null;
  name: string;
} | null;

let injectedDbUser: FakeUser = null;
type RequestRow = {
  id: number;
  tmdbId: number;
  type: string;
  title: string;
  author?: string | null;
  posterUrl: string | null;
  year: number | null;
  seasonMode?: string | null;
  seasons?: number[];
  status: string;
  requestedById: string;
  qualityProfileId: number | null;
  libraryMediaId: number | null;
  denyReason: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  requestedBy?: { id: string; name: string | null };
};
let requestRows: RequestRow[] = [];
let libraryRows: Array<{ tmdbId: number }> = [];
let nextRequestId = 1;
let requestersChooseSeasons = true;
let lastFindManyWhere: unknown;

const camel = (key: string) =>
  key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const camelize = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [camel(key), value]),
  );

const requestDbRow = (r: RequestRow) => ({
  id: r.id,
  tmdb_id: r.tmdbId,
  type: r.type,
  title: r.title,
  author: r.author ?? null,
  poster_url: r.posterUrl,
  year: r.year,
  season_mode: r.seasonMode ?? null,
  seasons: r.seasons ?? [],
  requested_by_id: r.requestedById,
  requestedById: r.requestedById,
  status: r.status,
  quality_profile_id: r.qualityProfileId,
  library_media_id: r.libraryMediaId,
  google_volume_id: null,
  book_quality_profile_id: null,
  library_book_id: null,
  deny_reason: r.denyReason,
  decided_by_id: null,
  created_at: r.createdAt,
  decided_at: r.decidedAt,
  requesterId: r.requestedBy?.id ?? r.requestedById,
  requesterName: r.requestedBy?.name ?? null,
});

function matches(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, value]) => {
    const [column = "", ...op] = key.split(" ");
    const actual = row[column];
    switch (op.join(" ")) {
      case "in":
        return (value as unknown[]).includes(actual);
      case "not in":
        return !(value as unknown[]).includes(actual);
      case "is":
        return actual == null;
      case "is not":
        return actual != null;
      default:
        return actual === value;
    }
  });
}

const prismaStub = {
  mediaSettings: {
    findUnique: async () => ({ requestersChooseSeasons }),
  },
  user: {
    findMany: async () =>
      injectedDbUser?.isAdmin ? [{ id: injectedDbUser.id }] : [],
  },
};

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select users": async () => injectedDbUser,
    "select media_requests": (query) => {
      if (query.sql.includes('order by "media_requests"."created_at" desc')) {
        lastFindManyWhere =
          query.where.requested_by_id !== undefined
            ? { requestedById: query.where.requested_by_id }
            : {};
      }
      return requestRows
        .map(requestDbRow)
        .filter((row) => matches(row, query.where));
    },
    "insert media_requests": ({ values }) => {
      const row: RequestRow = {
        id: nextRequestId++,
        tmdbId: (values.tmdb_id as number | null) ?? 0,
        type: values.type as string,
        title: values.title as string,
        author: (values.author as string | null) ?? null,
        posterUrl: (values.poster_url as string | null) ?? null,
        year: (values.year as number | null) ?? null,
        seasonMode: (values.season_mode as string | null) ?? null,
        seasons: (values.seasons as number[] | null) ?? [],
        status: values.status as string,
        requestedById: values.requested_by_id as string,
        qualityProfileId: null,
        libraryMediaId: null,
        denyReason: null,
        createdAt: EPOCH,
        decidedAt: null,
      };
      requestRows.push(row);
      return { id: row.id };
    },
    "update media_requests": ({ values, where }) => {
      const rows = requestRows.filter((r) => matches(requestDbRow(r), where));
      for (const row of rows) Object.assign(row, camelize(values));
      return rows.map(requestDbRow);
    },
    "delete media_requests": ({ where }) => {
      const gone = requestRows.filter((r) => matches(requestDbRow(r), where));
      requestRows = requestRows.filter((r) => !gone.includes(r));
      return gone.map((r) => ({ id: r.id }));
    },
    "select library_media": ({ where }) =>
      libraryRows
        .filter((m) => where.tmdb_id === m.tmdbId)
        .map((m) => ({ id: m.tmdbId, tmdb_id: m.tmdbId })),
    "select media_settings": async () => ({ requestersChooseSeasons }),
  }).db,
}));
mock.module("@rawkoon/api/db", () => dbModule({ prisma: prismaStub }));
mock.module("@rawkoon/api/lib/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        injectedDbUser ? { user: { id: injectedDbUser.id } } : null,
    },
    handler: async () => new Response("", { status: 404 }),
  },
  refreshOidcProviders: () => {},
}));
mock.module("@rawkoon/api/services/libraryFromTmdb", () => ({
  addOrUpdateLibraryFromTmdb: async ({ tmdb_id }: { tmdb_id: number }) => ({
    id: 900 + tmdb_id,
    tmdbId: tmdb_id,
    type: "movie",
    title: "T",
  }),
}));
mock.module("@rawkoon/api/workers/notificationService", () => ({
  getAllUsers: async () => [],
  createAndQueueNotification: async () => true,
}));

const { requestRoutes } = await import("@rawkoon/api/routes/requests");

afterAll(() => {
  mock.restore();
});

const ADMIN_USER: NonNullable<FakeUser> = {
  id: "u1",
  email: "admin@test.com",
  firstName: "Sam",
  lastName: null,
  isAdmin: true,
  locale: "en",
  lastLogin: null,
  createdAt: EPOCH,
  lastActivity: null,
  avatarUrl: null,
  navPosition: null,
  name: "Sam",
};

beforeEach(() => {
  injectedDbUser = ADMIN_USER;
  requestRows = [
    {
      id: 1,
      tmdbId: 9,
      type: "movie",
      title: "X",
      posterUrl: null,
      year: 2020,
      status: "pending",
      requestedById: "u1",
      qualityProfileId: null,
      libraryMediaId: null,
      denyReason: null,
      createdAt: EPOCH,
      decidedAt: null,
      requestedBy: { id: "u1", name: "Sam" },
    },
  ];
  libraryRows = [];
  nextRequestId = 2;
  requestersChooseSeasons = true;
});

describe("requestRoutes", () => {
  it("GET / returns snake_case mapped requests", async () => {
    // Ported to Hono; the edge mount strips the /api/requests prefix, so the
    // router serves this at "/".
    const res = await requestRoutes.request("/");
    const json = (await res.json()) as {
      requests: Array<Record<string, unknown>>;
    };
    expect(json.requests[0]).toMatchObject({
      id: 1,
      tmdb_id: 9,
      poster_url: null,
      requested_by: { id: "u1", name: "Sam" },
      created_at: "2026-06-19T00:00:00.000Z",
    });
  });

  it("GET / returns every request to an admin by default", async () => {
    await requestRoutes.request("/");
    expect(lastFindManyWhere).toEqual({});
  });

  it("GET /?mine=1 filters an admin to their own requests in the query", async () => {
    for (const flag of ["1", "true"]) {
      lastFindManyWhere = undefined;
      const res = await requestRoutes.request(`/?mine=${flag}`);
      expect(res.status).toBe(200);
      expect(lastFindManyWhere).toEqual({ requestedById: "u1" });
    }
  });

  it("GET /?mine=0 keeps the admin default", async () => {
    await requestRoutes.request("/?mine=0");
    expect(lastFindManyWhere).toEqual({});
  });

  it("POST / returns the new id", async () => {
    const res = await requestRoutes.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tmdb_id: 42, type: "movie", title: "X" }),
    });
    expect(await res.json()).toEqual({ id: 2 });
  });

  it("POST / stores a show request's season choice and GET / returns it", async () => {
    const res = await requestRoutes.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tmdb_id: 42,
        type: "show",
        title: "X",
        season_mode: "pick",
        seasons: [1, 3],
      }),
    });
    expect(res.status).toBe(200);
    const list = (await (await requestRoutes.request("/")).json()) as {
      requests: Array<Record<string, unknown>>;
    };
    expect(list.requests.find((r) => r.id === 2)).toMatchObject({
      season_mode: "pick",
      seasons: [1, 3],
    });
    expect(list.requests[0]).toMatchObject({ season_mode: null, seasons: [] });
  });

  it("POST / drops a non-admin's season choice when requesters may not choose", async () => {
    injectedDbUser = { ...ADMIN_USER, id: "u2", isAdmin: false };
    requestersChooseSeasons = false;
    const res = await requestRoutes.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tmdb_id: 42,
        type: "show",
        title: "X",
        season_mode: "pick",
        seasons: [1],
      }),
    });
    expect(res.status).toBe(200);
    expect(requestRows.find((r) => r.id === 2)).toMatchObject({
      seasonMode: null,
      seasons: [],
    });
  });

  it("POST / rejects season options on a movie and a malformed pick", async () => {
    for (const body of [
      { tmdb_id: 42, type: "movie", title: "X", season_mode: "all" },
      { tmdb_id: 42, type: "show", title: "X", season_mode: "pick" },
      { tmdb_id: 42, type: "show", title: "X", seasons: [1] },
    ]) {
      const res = await requestRoutes.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
    }
  });

  it("POST /:id/approve rejects season options on a movie request", async () => {
    const res = await requestRoutes.request("/1/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quality_profile_id: 1, season_mode: "all" }),
    });
    expect(res.status).toBe(400);
  });

  it("GET /status tells the caller whether the request is theirs", async () => {
    injectedDbUser = { ...ADMIN_USER, id: "u2", isAdmin: false };
    requestRows[0].denyReason = "no";
    requestRows[0].status = "denied";
    const other = await requestRoutes.request("/status?tmdb_id=9&type=movie");
    expect(((await other.json()) as { request: unknown }).request).toEqual({
      id: 1,
      status: "denied",
      deny_reason: null,
      mine: false,
    });

    injectedDbUser = ADMIN_USER;
    const own = await requestRoutes.request("/status?tmdb_id=9&type=movie");
    expect(((await own.json()) as { request: unknown }).request).toEqual({
      id: 1,
      status: "denied",
      deny_reason: "no",
      mine: true,
    });
  });

  it("DELETE /:id withdraws the caller's pending request", async () => {
    const res = await requestRoutes.request("/1", { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(requestRows).toEqual([]);
  });

  it("DELETE /:id 404s on another user's request for a non-admin", async () => {
    injectedDbUser = { ...ADMIN_USER, id: "u2", isAdmin: false };
    const res = await requestRoutes.request("/1", { method: "DELETE" });
    expect(res.status).toBe(404);
    expect(requestRows).toHaveLength(1);
  });

  it("DELETE /:id 400s on an approved request", async () => {
    requestRows[0].status = "approved";
    const res = await requestRoutes.request("/1", { method: "DELETE" });
    expect(res.status).toBe(400);
    expect(requestRows).toHaveLength(1);
  });

  it("DELETE /:id 404s on a non-numeric id", async () => {
    const res = await requestRoutes.request("/abc", { method: "DELETE" });
    expect(res.status).toBe(404);
    expect(requestRows).toHaveLength(1);
  });
});
