import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  fetchSeerrBlocklist,
  fetchSeerrRequests,
  fetchSeerrTitleMetadata,
  fetchSeerrUserWatchlist,
  fetchSeerrUsers,
  fetchSeerrVersion,
  probeSeerr,
  SeerrUnsupportedError,
} from "./seerrClient";

const config = { website_url: "http://seerr.test", api_key: "secret-key" };

let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null =
  null;

function stubFetch(
  handler: (url: URL, init?: RequestInit) => Response | Promise<Response>,
) {
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => handler(new URL(String(input)), init)) as unknown as typeof fetch);
}

afterEach(() => {
  fetchSpy?.mockRestore();
  fetchSpy = null;
});

describe("Seerr client", () => {
  it("sends the API key and probes /auth/me", async () => {
    const seenKeys: (string | null)[] = [];
    stubFetch((url, init) => {
      seenKeys.push(new Headers(init?.headers).get("X-Api-Key"));
      expect(url.pathname).toBe("/api/v1/auth/me");
      return Response.json({ id: 1, email: "admin@example.com" });
    });
    await probeSeerr(config);
    expect(seenKeys[0]).toBe("secret-key");
  });

  it("pages through users", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      email: `u${i + 1}@example.com`,
      username: `user${i + 1}`,
      permissions: 32,
    }));
    stubFetch((url) => {
      const skip = Number(url.searchParams.get("skip"));
      if (skip === 0) {
        return Response.json({
          pageInfo: { page: 1, pages: 2, results: 101 },
          results: page1,
        });
      }
      return Response.json({
        pageInfo: { page: 2, pages: 2, results: 101 },
        results: [{ id: 101, email: "last@example.com", permissions: 2 }],
      });
    });
    const users = await fetchSeerrUsers(config);
    expect(users).toHaveLength(101);
    expect(users[100]).toMatchObject({
      id: 101,
      email: "last@example.com",
      displayName: "last@example.com",
    });
  });

  it("keeps users with an empty email instead of dropping them", async () => {
    stubFetch(() =>
      Response.json({
        pageInfo: { page: 1, pages: 1, results: 2 },
        results: [
          { id: 5, email: "", username: "noemail", permissions: 32 },
          { id: 6, permissions: 32 },
        ],
      }),
    );
    const users = await fetchSeerrUsers(config);
    expect(users).toHaveLength(2);
    expect(users[0]).toMatchObject({
      id: 5,
      email: "",
      displayName: "noemail",
    });
    expect(users[1]).toMatchObject({
      id: 6,
      email: "",
      displayName: "Seerr user 6",
    });
  });

  it("parses requests, seasons and 4K flags", async () => {
    stubFetch(() =>
      Response.json({
        pageInfo: { page: 1, pages: 1, results: 2 },
        results: [
          {
            id: 10,
            status: 2,
            is4k: true,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-02T00:00:00.000Z",
            requestedBy: {
              id: 7,
              email: "viewer@example.com",
              displayName: "Viewer",
            },
            media: { tmdbId: 123, mediaType: "tv", status: 2, status4k: 5 },
            seasons: [
              { seasonNumber: 1 },
              { seasonNumber: 2 },
              { seasonNumber: 0 },
            ],
          },
          {
            id: 11,
            status: 1,
            type: "movie",
            media: { tmdbId: "456" },
            requestedBy: { id: 8, email: "other@example.com" },
          },
        ],
      }),
    );
    const requests = await fetchSeerrRequests(config);
    expect(requests).toEqual([
      {
        id: 10,
        status: 2,
        is4k: true,
        tmdbId: 123,
        type: "show",
        mediaStatus: 5,
        requestedBy: {
          id: 7,
          email: "viewer@example.com",
          displayName: "Viewer",
        },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
        seasons: [0, 1, 2],
      },
      {
        id: 11,
        status: 1,
        is4k: false,
        tmdbId: 456,
        type: "movie",
        mediaStatus: null,
        requestedBy: {
          id: 8,
          email: "other@example.com",
          displayName: "other@example.com",
        },
        createdAt: null,
        updatedAt: null,
        seasons: [],
      },
    ]);
  });

  it("reads a user's watchlist and marks 404 as unsupported", async () => {
    stubFetch((url) => {
      expect(url.pathname).toBe("/api/v1/user/7/watchlist");
      return Response.json({
        page: 1,
        totalPages: 1,
        totalResults: 1,
        results: [{ tmdbId: 500, type: "movie", title: "Watch me" }],
      });
    });
    expect(await fetchSeerrUserWatchlist(config, 7)).toEqual([
      { tmdbId: 500, type: "movie", title: "Watch me" },
    ]);

    fetchSpy?.mockRestore();
    stubFetch(() => new Response(null, { status: 404 }));
    await expect(fetchSeerrUserWatchlist(config, 7)).rejects.toBeInstanceOf(
      SeerrUnsupportedError,
    );
  });

  it("reads version without the ineffective checkUpdateAvailable string", async () => {
    const queryFlags: boolean[] = [];
    stubFetch((url) => {
      expect(url.pathname).toBe("/api/v1/status");
      queryFlags.push(url.searchParams.has("checkUpdateAvailable"));
      return Response.json({ version: "2.0.0" });
    });
    expect(await fetchSeerrVersion(config)).toBe("2.0.0");
    expect(queryFlags[0]).toBe(false);
  });

  it("reads blocklisted titles", async () => {
    stubFetch((url) => {
      expect(url.pathname).toBe("/api/v1/blocklist");
      expect(url.searchParams.get("filter")).toBe("all");
      return Response.json({
        pageInfo: { page: 1, pages: 1, results: 2 },
        results: [
          { tmdbId: 1, mediaType: "tv", title: "Blocked Show" },
          { tmdbId: 2, type: "movie", title: "Blocked Movie" },
        ],
      });
    });
    expect(await fetchSeerrBlocklist(config)).toEqual([
      { tmdbId: 1, type: "show", title: "Blocked Show" },
      { tmdbId: 2, type: "movie", title: "Blocked Movie" },
    ]);
  });

  it("normalizes title metadata", async () => {
    stubFetch(() =>
      Response.json({
        title: "A Movie",
        releaseDate: "2024-05-01",
        posterPath: "/poster.jpg",
        overview: "Plot",
        voteAverage: 7.5,
      }),
    );
    expect(await fetchSeerrTitleMetadata(config, 99, "movie")).toEqual({
      title: "A Movie",
      year: 2024,
      posterUrl: "https://image.tmdb.org/t/p/w342/poster.jpg",
      overview: "Plot",
      voteAverage: 7.5,
      releaseDate: new Date("2024-05-01"),
    });
  });
});
