import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

Bun.env.SECRET_KEY = "jellyfin-profile-test-secret-key-0123456789ab";

type Row = Record<string, unknown>;
const integrationFindFirst = mock(
  async (_args: unknown): Promise<Row | null> => null,
);
const findUser = mock(async (_q: FakeQuery): Promise<Row | null> => null);
const updateUser = mock(async (_q: FakeQuery) => ({ id: "user-1" }));
const passkeyCount = mock(async () => 0);
const deleteSessions = mock(async (_q: FakeQuery) => ({}));

mock.module("@rawkoon/api/db", () => ({
  prisma: { integration: { findFirst: integrationFindFirst } },
}));
mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select integrations": (q) => integrationFindFirst(q),
    "select users": findUser,
    "update users": updateUser,
    "select ba_passkeys": async () => ({ n: String(await passkeyCount()) }),
    "delete ba_sessions": deleteSessions,
  }).db,
}));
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
    findUser,
    updateUser,
    passkeyCount,
    deleteSessions,
    getSession,
  ]) {
    m.mockClear();
  }
  integrationFindFirst.mockImplementation(async () => integration());
  findUser.mockImplementation(async () => ({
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
    findUser.mockImplementation(async ({ where }) =>
      where.jellyfin_user_id ? null : { id: "user-1", avatarUrl: "/mine.png" },
    );
    const res = await call("POST", { username: "viewer", password: "pw" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jellyfin_name: "viewer" });
    const { where, values } = updateUser.mock.calls[0]![0];
    expect(where).toEqual({ id: "user-1" });
    expect(values.jellyfin_user_id).toBe("jf-1");
    expect(deleteSessions.mock.calls[0]![0].where).toEqual({
      "user_id in": ["user-1"],
      provider_id: "jellyfin",
      "user_agent like": "Jellyfin: %",
      "id !=": "session-current",
    });
  });

  it("revokes every Jellyfin session when the caller has no session id", async () => {
    jellyfin({ auth: () => authOk() });
    findUser.mockImplementation(async ({ where }) =>
      where.jellyfin_user_id ? null : { id: "user-1" },
    );
    getSession.mockImplementation(async () => null);
    const res = await call("POST", { username: "viewer", password: "pw" });
    expect(res.status).toBe(200);
    const { where } = deleteSessions.mock.calls[0]![0];
    expect(where).not.toHaveProperty("id !=");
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
    findUser.mockImplementation(async () => {
      throw new Error("database down");
    });
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const res = await call("POST", { username: "viewer", password: "pw" });
    errorSpy.mockRestore();
    expect(res.status).toBe(500);
  });

  it("answers 409 when the Jellyfin user belongs to another account", async () => {
    jellyfin({ auth: () => authOk() });
    findUser.mockImplementation(async () => ({ id: "someone-else" }));
    const res = await call("POST", { username: "viewer", password: "pw" });
    expect(res.status).toBe(409);
    expect(updateUser).not.toHaveBeenCalled();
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
    findUser.mockImplementation(async () => ({
      id: "user-1",
      passwordHash: null,
      jellyfinUserId: "jf-1",
    }));
    const res = await call("DELETE");
    expect(res.status).toBe(400);
    expect(updateUser).not.toHaveBeenCalled();
    expect(deleteSessions).not.toHaveBeenCalled();
  });

  it("unlinks a user who has a passkey and revokes their Jellyfin sessions", async () => {
    findUser.mockImplementation(async () => ({
      id: "user-1",
      passwordHash: null,
      jellyfinUserId: "jf-1",
    }));
    passkeyCount.mockImplementation(async () => 1);
    const res = await call("DELETE");
    expect(res.status).toBe(200);
    const { where, values } = updateUser.mock.calls[0]![0];
    expect(where).toEqual({ id: "user-1" });
    expect(values.jellyfin_user_id).toBe(null);
    expect(deleteSessions).toHaveBeenCalledTimes(1);
  });

  it("revokes Jellyfin sessions without excluding the caller's own", async () => {
    // A caller on a Jellyfin session is signed out by unlinking; one on a password session is untouched by the same filter.
    findUser.mockImplementation(async () => ({
      id: "user-1",
      passwordHash: "hash",
      jellyfinUserId: "jf-1",
    }));
    await call("DELETE");
    const { where } = deleteSessions.mock.calls[0]![0];
    expect(where).not.toHaveProperty("id !=");
  });

  it("unlinks a user who has a password", async () => {
    findUser.mockImplementation(async () => ({
      id: "user-1",
      passwordHash: "hash",
      jellyfinUserId: "jf-1",
    }));
    expect((await call("DELETE")).status).toBe(200);
  });
});

describe("GET /api/profile/jellyfin", () => {
  it("returns the Jellyfin name for a linked user", async () => {
    findUser.mockImplementation(async () => ({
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
    findUser.mockImplementation(async () => ({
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
