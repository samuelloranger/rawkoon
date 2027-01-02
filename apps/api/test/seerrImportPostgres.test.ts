/**
 * Real Postgres check for the Seerr import: the user email/seerr link rows,
 * credential account, media request and watchlist survive real constraints,
 * including the unique seerr_user_id index. Skips without DATABASE_URL.
 */
import { randomInt, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, mock, spyOn } from "bun:test";
import { createKysely } from "../src/db/createKysely";

const hasDb = !!process.env.DATABASE_URL;
// test/preload.ts fakes the shared client, so a real connection is built here.
const db = createKysely(process.env.DATABASE_URL);
mock.module("@rawkoon/api/db/kysely", () => ({ db }));
const { applySeerrImport } = await import("../src/services/seerr/seerrImport");

const suffix = randomUUID().slice(0, 8);
const seerrUserId = randomInt(1_000_000_000, 1_900_000_000);
const tmdbId = randomInt(1_000_000_000, 1_900_000_000);
const watchTmdbId = randomInt(1_000_000_000, 1_900_000_000);
const email = `seerr-it-${suffix}@example.com`;
const config = { website_url: "http://seerr.postgres.test", api_key: "key" };

function seerrJson(body: unknown) {
  return Response.json(body);
}

describe.skipIf(!hasDb)("Seerr import against Postgres", () => {
  let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null =
    null;

  afterAll(async () => {
    fetchSpy?.mockRestore();
    await db
      .deleteFrom("users")
      .where("email", "=", email)
      .execute()
      .catch(() => {});
    await db.destroy();
  });

  it("writes the user/account/request/watchlist and re-runs idempotently", async () => {
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
    ) => {
      const url = new URL(String(input));
      const path = url.pathname;
      if (path === "/api/v1/status") {
        return seerrJson({ version: "2.0.0" });
      }
      if (path === "/api/v1/user") {
        return seerrJson({
          pageInfo: { page: 1, pages: 1, results: 1 },
          results: [
            {
              id: seerrUserId,
              email,
              username: `it-${suffix}`,
              permissions: 32,
            },
          ],
        });
      }
      if (path === "/api/v1/request") {
        return seerrJson({
          pageInfo: { page: 1, pages: 1, results: 1 },
          results: [
            {
              id: 1,
              status: 1,
              is4k: false,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-02T00:00:00.000Z",
              requestedBy: { id: seerrUserId, email, displayName: "IT User" },
              media: { tmdbId, mediaType: "movie", status: 2 },
              seasons: [],
            },
          ],
        });
      }
      if (path === "/api/v1/blocklist") {
        return seerrJson({
          pageInfo: { page: 0, pages: 0, results: 0 },
          results: [],
        });
      }
      if (path === `/api/v1/user/${seerrUserId}/watchlist`) {
        return seerrJson({
          page: 1,
          totalPages: 1,
          totalResults: 1,
          results: [
            { tmdbId: watchTmdbId, type: "movie", title: "Watch Title" },
          ],
        });
      }
      if (path.startsWith("/api/v1/movie/")) {
        return seerrJson({
          title:
            path === `/api/v1/movie/${watchTmdbId}`
              ? "Watch Title"
              : "Pending Title",
          releaseDate: "2024-01-01",
          posterPath: null,
          overview: null,
          voteAverage: null,
        });
      }
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch);

    const first = await applySeerrImport(config);
    expect(first.users.created).toBe(1);
    expect(first.requests.created).toBe(1);
    expect(first.watchlists.imported).toBe(1);

    const user = await db
      .selectFrom("users")
      .select(["id", "seerrUserId", "passwordHash"])
      .where("email", "=", email)
      .executeTakeFirstOrThrow();
    expect(user.seerrUserId).toBe(seerrUserId);
    expect(user.passwordHash).toBeTruthy();

    const account = await db
      .selectFrom("baAccounts")
      .select(["id", "userId"])
      .where("userId", "=", user.id)
      .where("providerId", "=", "credential")
      .executeTakeFirst();
    expect(account).toBeDefined();

    const request = await db
      .selectFrom("mediaRequests")
      .select(["id", "status", "requestedById"])
      .where("tmdbId", "=", tmdbId)
      .where("type", "=", "movie")
      .executeTakeFirstOrThrow();
    expect(request).toMatchObject({
      status: "pending",
      requestedById: user.id,
    });

    const watchlist = await db
      .selectFrom("watchlistItems")
      .select(["id", "tmdbId"])
      .where("userId", "=", user.id)
      .execute();
    expect(watchlist).toHaveLength(1);
    expect(watchlist[0]?.tmdbId).toBe(watchTmdbId);

    // The real unique index rejects a second account linked to the same Seerr user.
    await expect(
      db
        .insertInto("users")
        .values({
          id: randomUUID(),
          name: "Duplicate Seerr User",
          email: `seerr-it-dup-${suffix}@example.com`,
          emailVerified: true,
          isAdmin: false,
          locale: "en",
          seerrUserId,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .execute(),
    ).rejects.toThrow();

    const second = await applySeerrImport(config);
    expect(second.users).toMatchObject({ created: 0, skipped: 1 });
    expect(second.requests).toMatchObject({ created: 0, updated: 1 });
    expect(second.watchlists).toMatchObject({
      imported: 0,
      updated: 1,
    });
    expect(
      await db
        .selectFrom("mediaRequests")
        .select("id")
        .where("tmdbId", "=", tmdbId)
        .where("type", "=", "movie")
        .execute(),
    ).toHaveLength(1);
    expect(
      await db
        .selectFrom("watchlistItems")
        .select("id")
        .where("userId", "=", user.id)
        .execute(),
    ).toHaveLength(1);
  });
});
