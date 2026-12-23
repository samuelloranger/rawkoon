import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";

Bun.env.SECRET_KEY = "jellyfin-profile-test-secret-key-0123456789ab";

type Row = Record<string, unknown>;
const integrationFindFirst = mock(
  async (_args: unknown): Promise<Row | null> => null,
);
const userFindUnique = mock(async (_q: FakeQuery): Promise<Row | null> => null);
const userUpdate = mock(async (_data: unknown, _q: FakeQuery) => ({}));
const passkeyCount = mock(async (_q: FakeQuery) => 0);
const sessionDeleteMany = mock(async (_q: FakeQuery) => 1);

mock.module("@rawkoon/api/db", () => ({
  prisma: { integration: { findFirst: integrationFindFirst } },
}));
const { db } = fakeDb({
  Integration: {
    first: (q: FakeQuery) =>
      integrationFindFirst({ where: { type: q.eq.type } }),
  },
  User: { first: userFindUnique, updateFirst: userUpdate },
  BaPasskey: { count: passkeyCount },
  BaSession: { deleteAll: sessionDeleteMany },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));
mock.module("@rawkoon/api/middleware/hono/auth", () => ({
  requireUser: async (
    c: { set: (k: string, v: unknown) => void },
    next: () => Promise<void>,
  ) => {
    c.set("user", { id: "user-1" });
    await next();
  },
  requireAdmin: async (_c: unknown, next: () => Promise<void>) => next(),
  ensureAdmin: () => null,
}));

const getSession = mock(
  async (_args: unknown): Promise<{ session: { id: string } } | null> => ({
    session: { id: "session-current" },
  }),
);
mock.module("@rawkoon/api/lib/auth", () => ({
  auth: { api: { getSession } },
}));

const { encrypt } = await import("@rawkoon/api/services/crypto");
const { invalidateIntegrationConfigCache } = await import(
  "@rawkoon/api/services/integrationConfigCache"
);
const { profileRoutes } = await import("./index");

const integration = (flags: Row = { sign_in_enabled: true }) => ({
  enabled: true,
  config: {
    website_url: "http://jellyfin.test",
    api_key: encrypt("admin-key"),
    ...flags,
  },
});

const call = (method: string, body?: unknown) =>
  profileRoutes.fetch(
    new Request("http://localhost/jellyfin", {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | undefined;
const jellyfin = (handlers: {
  auth?: () => Response;
  users?: () => Response;
}) => {
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
    url: string | URL | Request,
  ) => {
    const u = String(url);
    if (u.endsWith("/Users/AuthenticateByName")) return handlers.auth!();
    if (u.endsWith("/Users")) return handlers.users!();
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch);
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const authOk = (disabled = false) =>
  json({
    AccessToken: "t",
    User: { Id: "jf-1", Name: "viewer", Policy: { IsDisabled: disabled } },
  });

beforeEach(() => {
  invalidateIntegrationConfigCache();
  for (const m of [
    integrationFindFirst,
    userFindUnique,
    userUpdate,
    passkeyCount,
    sessionDeleteMany,
    getSession,
  ]) {
    m.mockClear();
  }
  integrationFindFirst.mockImplementation(async () => integration());
  userFindUnique.mockImplementation(async () => ({
    id: "user-1",
    passwordHash: "hash",
    jellyfinUserId: null,
    avatarUrl: "/mine.png",
  }));
  passkeyCount.mockImplementation(async () => 0);
  // mockClear keeps implementations, and a test overrides this one.
  getSession.mockImplementation(async () => ({
    session: { id: "session-current" },
  }));
});
afterEach(() => fetchSpy?.mockRestore());

describe("POST /api/profile/jellyfin", () => {
  it("links the Jellyfin user and revokes Jellyfin-based sessions", async () => {
    jellyfin({ auth: () => authOk() });
    userFindUnique.mockImplementation(async (q) =>
      q.eq.jellyfinUserId ? null : { id: "user-1", avatarUrl: "/mine.png" },
    );
    const res = await call("POST", { username: "viewer", password: "pw" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jellyfin_name: "viewer" });
    expect(userUpdate).toHaveBeenCalledWith(
      { jellyfinUserId: "jf-1" },
      expect.objectContaining({ eq: { id: "user-1" } }),
    );
    expect(sessionDeleteMany).toHaveBeenCalledTimes(1);
    const q = sessionDeleteMany.mock.calls[0]?.[0];
    expect(q?.eq).toEqual({ userId: "user-1" });
    // Jellyfin-marked sessions of user-1, except the caller's own.
    expect(
      q?.matches({
        id: "session-current",
        userId: "user-1",
        providerId: "jellyfin",
        userAgent: null,
      }),
    ).toBe(false);
    expect(
      q?.matches({
        id: "other",
        userId: "user-1",
        providerId: "jellyfin",
        userAgent: null,
      }),
    ).toBe(true);
    expect(
      q?.matches({
        id: "other",
        userId: "user-1",
        providerId: null,
        userAgent: "Jellyfin: TV",
      }),
    ).toBe(true);
    expect(
      q?.matches({
        id: "other",
        userId: "user-1",
        providerId: null,
        userAgent: "Mozilla",
      }),
    ).toBe(false);
    expect(
      q?.matches({
        id: "other",
        userId: "user-2",
        providerId: "jellyfin",
        userAgent: null,
      }),
    ).toBe(false);
  });

  it("revokes every Jellyfin session when the caller has no session id", async () => {
    jellyfin({ auth: () => authOk() });
    userFindUnique.mockImplementation(async (q) =>
      q.eq.jellyfinUserId ? null : { id: "user-1" },
    );
    getSession.mockImplementation(async () => null);
    const res = await call("POST", { username: "viewer", password: "pw" });
    expect(res.status).toBe(200);
    const q = sessionDeleteMany.mock.calls[0]?.[0];
    expect(q?.eq).toEqual({ userId: "user-1" });
    expect(
      q?.matches({
        id: "session-current",
        userId: "user-1",
        providerId: "jellyfin",
        userAgent: null,
      }),
    ).toBe(true);
  });

  it("answers 502 when the request to Jellyfin fails", async () => {
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => {
      throw new TypeError("connection refused");
    }) as unknown as typeof fetch);
    const res = await call("POST", { username: "viewer", password: "pw" });
    expect(res.status).toBe(502);
  });

  it("does not turn a local failure into a 502", async () => {
    jellyfin({ auth: () => authOk() });
    userFindUnique.mockImplementation(async () => {
      throw new Error("database down");
    });
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const res = await call("POST", { username: "viewer", password: "pw" });
    errorSpy.mockRestore();
    expect(res.status).toBe(500);
  });

  it("answers 409 when the Jellyfin user belongs to another account", async () => {
    jellyfin({ auth: () => authOk() });
    userFindUnique.mockImplementation(async () => ({ id: "someone-else" }));
    const res = await call("POST", { username: "viewer", password: "pw" });
    expect(res.status).toBe(409);
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("answers 401 for wrong Jellyfin credentials", async () => {
    jellyfin({ auth: () => new Response(null, { status: 401 }) });
    const res = await call("POST", { username: "viewer", password: "bad" });
    expect(res.status).toBe(401);
  });

  it("answers 502 when Jellyfin is unreachable", async () => {
    jellyfin({ auth: () => new Response(null, { status: 500 }) });
    const res = await call("POST", { username: "viewer", password: "pw" });
    expect(res.status).toBe(502);
  });

  it("answers 404 while Jellyfin sign-in is off", async () => {
    integrationFindFirst.mockImplementation(async () =>
      integration({ sign_in_enabled: false }),
    );
    const res = await call("POST", { username: "viewer", password: "pw" });
    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/profile/jellyfin", () => {
  it("refuses to unlink a user with no other way to sign in", async () => {
    userFindUnique.mockImplementation(async () => ({
      id: "user-1",
      passwordHash: null,
      jellyfinUserId: "jf-1",
    }));
    const res = await call("DELETE");
    expect(res.status).toBe(400);
    expect(userUpdate).not.toHaveBeenCalled();
    expect(sessionDeleteMany).not.toHaveBeenCalled();
  });

  it("unlinks a user who has a passkey and revokes their Jellyfin sessions", async () => {
    userFindUnique.mockImplementation(async () => ({
      id: "user-1",
      passwordHash: null,
      jellyfinUserId: "jf-1",
    }));
    passkeyCount.mockImplementation(async () => 1);
    const res = await call("DELETE");
    expect(res.status).toBe(200);
    expect(userUpdate).toHaveBeenCalledWith(
      { jellyfinUserId: null },
      expect.objectContaining({ eq: { id: "user-1" } }),
    );
    expect(sessionDeleteMany).toHaveBeenCalledTimes(1);
  });

  it("revokes Jellyfin sessions without excluding the caller's own", async () => {
    // A caller on a Jellyfin session is signed out by unlinking; one on a password session is untouched by the same filter.
    userFindUnique.mockImplementation(async () => ({
      id: "user-1",
      passwordHash: "hash",
      jellyfinUserId: "jf-1",
    }));
    await call("DELETE");
    const q = sessionDeleteMany.mock.calls[0]?.[0];
    expect(q?.eq).toEqual({ userId: "user-1" });
    expect(
      q?.matches({
        id: "session-current",
        userId: "user-1",
        providerId: "jellyfin",
        userAgent: null,
      }),
    ).toBe(true);
  });

  it("unlinks a user who has a password", async () => {
    userFindUnique.mockImplementation(async () => ({
      id: "user-1",
      passwordHash: "hash",
      jellyfinUserId: "jf-1",
    }));
    expect((await call("DELETE")).status).toBe(200);
  });
});

describe("GET /api/profile/jellyfin", () => {
  it("returns the Jellyfin name for a linked user", async () => {
    userFindUnique.mockImplementation(async () => ({
      id: "user-1",
      passwordHash: "hash",
      jellyfinUserId: "jf-1",
    }));
    jellyfin({ users: () => json([{ Id: "jf-1", Name: "viewer" }]) });
    const res = await call("GET");
    expect(await res.json()).toEqual({
      linked: true,
      jellyfin_name: "viewer",
      can_unlink: true,
    });
  });

  it("still reports the link when Jellyfin is unreachable", async () => {
    userFindUnique.mockImplementation(async () => ({
      id: "user-1",
      passwordHash: null,
      jellyfinUserId: "jf-1",
    }));
    jellyfin({ users: () => new Response(null, { status: 500 }) });
    const res = await call("GET");
    expect(await res.json()).toEqual({
      linked: true,
      jellyfin_name: null,
      can_unlink: false,
    });
  });

  it("reports an unlinked user", async () => {
    const res = await call("GET");
    expect(await res.json()).toEqual({
      linked: false,
      jellyfin_name: null,
      can_unlink: false,
    });
  });
});
