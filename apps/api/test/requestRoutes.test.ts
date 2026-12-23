/**
 * Route tests for /api/requests — isolated prisma + auth stubs (see custom-formats).
 */
import { describe, it, expect, beforeEach, mock, afterAll } from "bun:test";
import { dbModule } from "./mocks/prisma";
import { fakeDb, type FakeQuery } from "./mocks/prisma8";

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
let requestRows: Array<{
  id: number;
  tmdbId: number;
  type: string;
  title: string;
  posterUrl: string | null;
  year: number | null;
  status: string;
  requestedById: string;
  qualityProfileId: number | null;
  libraryMediaId: number | null;
  denyReason: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  requestedBy?: { id: string; name: string | null };
}> = [];
let libraryRows: Array<{ tmdbId: number }> = [];
let nextRequestId = 1;
let requestersChooseSeasons = true;
let lastFindManyWhere: unknown;

const prismaStub = {
  libraryMedia: {
    findUnique: async ({ where }: { where: { tmdbId: number } }) =>
      libraryRows.find((m) => m.tmdbId === where.tmdbId) ?? null,
    update: async () => ({}),
  },
  mediaRequest: {
    findMany: async ({ where }: { where?: unknown } = {}) => {
      lastFindManyWhere = where;
      return requestRows;
    },
    findUnique: async ({
      where,
    }: {
      where: { id?: number; tmdbId_type?: { tmdbId: number; type: string } };
    }) => {
      if (where.id != null)
        return requestRows.find((r) => r.id === where.id) ?? null;
      const k = where.tmdbId_type!;
      return (
        requestRows.find((r) => r.tmdbId === k.tmdbId && r.type === k.type) ??
        null
      );
    },
    findFirst: async () => null,
    create: async ({
      data,
    }: {
      data: {
        tmdbId: number;
        type: string;
        title: string;
        posterUrl: string | null;
        year: number | null;
        requestedById: string;
        status: string;
      };
    }) => {
      const row = {
        id: nextRequestId++,
        ...data,
        qualityProfileId: null,
        libraryMediaId: null,
        denyReason: null,
        createdAt: EPOCH,
        decidedAt: null,
      };
      requestRows.push(row);
      return row;
    },
    update: async ({
      where,
      data,
    }: {
      where: { id: number };
      data: Record<string, unknown>;
    }) => {
      const row = requestRows.find((r) => r.id === where.id)!;
      Object.assign(row, data);
      return row;
    },
    deleteMany: async ({
      where,
    }: {
      where: { id: number; status: { in: string[] } };
    }) => {
      const before = requestRows.length;
      requestRows = requestRows.filter(
        (r) => r.id !== where.id || !where.status.in.includes(r.status),
      );
      return { count: before - requestRows.length };
    },
  },
  mediaSettings: {
    findUnique: async () => ({ requestersChooseSeasons }),
  },
  user: {
    findUnique: async () => injectedDbUser,
  },
};

mock.module("@rawkoon/api/db", () => dbModule({ prisma: prismaStub }));
// Admin notification targets read users through the Prisma 8 client.
// The request list and title lookup read through the Prisma 8 client too; the join supplies requestedBy.
const { db: userDb } = fakeDb({
  // Request deletes and reads on the Prisma 8 client; the rows are shared with the stub above.
  MediaRequest: {
    all: (q: FakeQuery) => {
      lastFindManyWhere = q.eq;
      return requestRows.filter(q.matches).map((r) => ({
        ...r,
        requestedBy: r.requestedBy ?? { id: r.requestedById, name: null },
      }));
    },
    first: (q: FakeQuery) => requestRows.find((r) => q.matches(r)) ?? null,
    create: (data: Record<string, unknown>) => {
      const row = {
        id: nextRequestId++,
        ...data,
        qualityProfileId: null,
        libraryMediaId: null,
        denyReason: null,
        createdAt: EPOCH,
        decidedAt: null,
      };
      requestRows.push(row as (typeof requestRows)[number]);
      return row;
    },
    updateFirst: (data: Record<string, unknown>, q: FakeQuery) => {
      const row = requestRows.find((r) => q.matches(r));
      if (!row) return null;
      Object.assign(row, data);
      return row;
    },
    deleteAll: (q: FakeQuery) => {
      const hit = requestRows.filter((r) => q.matches(r));
      requestRows = requestRows.filter((r) => !hit.includes(r));
      return hit;
    },
  },
  User: {
    all: (q: FakeQuery) =>
      injectedDbUser?.isAdmin
        ? [
            {
              id: injectedDbUser.id,
              locale: null,
              notificationPreferences: null,
              isAdmin: true,
            },
          ].filter(q.matches)
        : [],
  },
  LibraryMedia: {
    first: (q: FakeQuery) =>
      libraryRows.find((m) => m.tmdbId === q.eq.tmdbId) ?? null,
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db: userDb }));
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
