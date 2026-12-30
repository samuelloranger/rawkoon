/** Bad or repeated input answers a 4xx that says what is wrong, never a 500. */
import { beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import type { Hono } from "hono";
import { factory } from "@rawkoon/api/honoEnv";
import { type FakeQuery, fakeTables } from "./mocks/kysely";

Bun.env.SECRET_KEY = "bad-input-test-secret-key-0123456789abcdef";

const pgError = (code: string) => () => {
  throw Object.assign(new Error(`postgres ${code}`), { code });
};

let apiKeys: string[] = [];

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    // The codes Postgres answers each bad write with.
    "insert grab_blocklist": pgError("23503"),
    "insert quality_profiles": pgError("22021"),
    "insert users": pgError("23505"),
    // Nothing should look these up with an id the column cannot hold.
    "select grab_blocklist": pgError("22003"),
    "select quality_profiles": pgError("22003"),
    "delete quality_profiles": pgError("22003"),
    "select shelves": pgError("22003"),
    "delete shelves": pgError("22003"),
    "delete ba_api_keys": (q: FakeQuery) => {
      const id = q.where.id as string;
      if (!apiKeys.includes(id)) return null;
      apiKeys = apiKeys.filter((key) => key !== id);
      return { id };
    },
    "select invitations": () => ({
      id: 1,
      email: "new@example.test",
      is_admin: false,
      locale: "en",
      status: "pending",
      expires_at: new Date(Date.now() + 3_600_000),
    }),
  }).db,
}));

const asAdmin = factory.createMiddleware(async (c, next) => {
  c.set("user", { id: "admin-1", is_admin: true } as never);
  await next();
});
mock.module("@rawkoon/api/middleware/hono/auth", () => ({
  requireUser: asAdmin,
  requireAdmin: asAdmin,
  ensureAdmin: () => null,
}));

const { libraryListRoutes } = await import(
  "@rawkoon/api/routes/library/libraryListRoutes"
);
const { mediasBlocklistRoutes } = await import(
  "@rawkoon/api/routes/medias/blocklist"
);
const { qualityProfilesRoutes } = await import(
  "@rawkoon/api/routes/quality-profiles"
);
const { adminApiKeyRoutes } = await import(
  "@rawkoon/api/routes/admin/apiKeyRoutes"
);
const { adminUserRoutes } = await import(
  "@rawkoon/api/routes/admin/adminUserRoutes"
);
const { publicAuthRoutes } = await import("@rawkoon/api/auth");
const { shelfRoutes } = await import("@rawkoon/api/routes/shelves");
const { libraryMetaRoutes } = await import(
  "@rawkoon/api/routes/library/libraryMetaRoutes"
);

async function send(app: Hono<any>, path: string, body?: unknown) {
  const res = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

beforeEach(() => {
  spyOn(console, "error").mockImplementation(() => {});
});

describe("ids that no column can hold", () => {
  it.each([-1, 0, 1.5, 2 ** 31])(
    "refuses to add tmdb_id %p to the library",
    async (tmdbId) => {
      const res = await send(libraryListRoutes, "/", {
        tmdb_id: tmdbId,
        type: "movie",
      });
      expect(res.status).toBe(400);
      expect(res.body.issues[0].path).toBe("tmdb_id");
    },
  );

  it.each(["media_id", "episode_id"])(
    "refuses %s out of range",
    async (key) => {
      const res = await send(mediasBlocklistRoutes, "/blocklist", {
        release_title: "Fixture",
        [key]: 2 ** 31,
      });
      expect(res.status).toBe(400);
      expect(res.body.issues[0].path).toBe(key);
    },
  );
});

describe("ids outside the 32-bit range elsewhere", () => {
  const tooBig = 2 ** 31;

  it.each([
    ["/1/entries", { tmdb_id: tooBig, type: "movie" }, "tmdb_id"],
    ["/", { name: "Fixture", cover_tmdb_id: tooBig }, "cover_tmdb_id"],
  ])("refuses it in a shelf body sent to %s", async (path, body, field) => {
    const res = await send(shelfRoutes, path, body);
    expect(res.status).toBe(400);
    expect(res.body.issues[0].path).toBe(field);
  });

  it("refuses it in a query string", async () => {
    const res = await shelfRoutes.request(
      `/for-title?type=movie&tmdb_id=${tooBig}`,
    );
    expect(res.status).toBe(400);
  });

  it.each([
    ["a validated path id", mediasBlocklistRoutes, `/blocklist/${tooBig}`],
    ["a path id parsed by hand", qualityProfilesRoutes, `/${tooBig}`],
    ["a shelf path id", shelfRoutes, `/${tooBig}`],
    ["a path id with trailing junk", qualityProfilesRoutes, "/1abc"],
  ])("refuses %s", async (_name, app, path) => {
    const res = await app.request(path, { method: "DELETE" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("refuses it in a nullable body id", async () => {
    const res = await libraryMetaRoutes.request("/1/quality-profile", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quality_profile_id: tooBig }),
    });
    expect(res.status).toBe(400);
  });
});

describe("references and text the database rejects", () => {
  it("answers 400 for a blocklist entry on a media that does not exist", async () => {
    const res = await send(mediasBlocklistRoutes, "/blocklist", {
      release_title: "Fixture",
      media_id: 123,
    });
    expect(res).toEqual({
      status: 400,
      body: { error: "Unknown media_id or episode_id" },
    });
  });

  it("answers 400 for a NUL character in a name", async () => {
    const res = await send(qualityProfilesRoutes, "/", {
      name: "bad\u0000name",
      min_resolution: 1080,
      preferred_sources: [],
      preferred_codecs: [],
      require_hdr: false,
      prefer_hdr: false,
    });
    expect(res).toEqual({
      status: 400,
      body: { error: "Text must not contain NUL characters" },
    });
  });

  it("finds a NUL nested in a list or a query string", async () => {
    const nested = await send(mediasBlocklistRoutes, "/blocklist", {
      release_title: "Fixture",
      extra: [{ "a\u0000": 1 }],
    });
    const query = await mediasBlocklistRoutes.request(
      "/blocklist?source=auto&q=%00",
    );
    expect(nested.status).toBe(400);
    expect(query.status).toBe(400);
  });
});

describe("repeated requests", () => {
  it("answers 404 when an API key is deleted twice", async () => {
    apiKeys = ["key-1"];
    const remove = () =>
      adminApiKeyRoutes.request("/api-keys/key-1", { method: "DELETE" });

    expect((await remove()).status).toBe(200);
    const again = await remove();
    expect(again.status).toBe(404);
    expect(await again.json()).toEqual({ error: "API key not found" });
  });

  // Concurrent calls all pass the lookup, then lose on the unique email.
  it("answers 400 when another call created the user first", async () => {
    const res = await send(adminUserRoutes, "/users", {
      email: "new@example.test",
      password: "Sup3r-secret-pass!",
    });
    expect(res).toEqual({
      status: 400,
      body: { error: "A user with this email already exists" },
    });
  });

  it("answers 400 when an invitation is accepted twice at once", async () => {
    const res = await send(publicAuthRoutes, "/api/auth/accept-invitation", {
      token: "invite-token",
      password: "Sup3r-secret-pass!",
    });
    expect(res).toEqual({
      status: 400,
      body: { error: "An account with this email already exists" },
    });
  });
});
