import { describe, it, expect, mock, afterAll, beforeEach } from "bun:test";
import { fakeTables } from "./mocks/kysely";

let clientEnabled = true;
let clientReachable = true;
let isAdmin = true;

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select download_history": () => [
      {
        id: 4,
        releaseTitle: "Some.Movie.2020.1080p",
        torrentHash: "AAA",
        season: null,
        episodeId: null,
        mediaId: 9,
        mediaTitle: "Some Movie",
        mediaType: "movie",
        mediaPosterUrl: null,
        episodeRowId: null,
        episodeSeason: null,
        episodeNumber: null,
      },
    ],
    "select users": async () => ({
      id: "u1",
      email: "test@example.com",
      firstName: "Test",
      lastName: "User",
      isAdmin,
      locale: null,
      lastLogin: null,
      createdAt: null,
      lastActivity: null,
      avatarUrl: null,
      navPosition: null,
    }),
  }).db,
}));
mock.module("@rawkoon/api/db", () => ({ prisma: {} }));
mock.module("@rawkoon/api/lib/auth", () => ({
  auth: {
    api: { getSession: async () => ({ user: { id: "u1" } }) },
    handler: async () => new Response("", { status: 404 }),
  },
  refreshOidcProviders: () => {},
}));
mock.module("@rawkoon/api/services/downloadClient/registry", () => ({
  buildAdapter: (type: string) => ({ type }),
  resolveActiveAdapter: async () =>
    clientEnabled
      ? {
          label: "rawkoon",
          adapter: {
            type: "transmission",
            listTorrents: async () => {
              if (!clientReachable) throw new Error("down");
              return [
                {
                  hash: "aaa",
                  name: "A",
                  progress: 0.25,
                  dlSpeed: 1000,
                  state: "downloading",
                  sizeBytes: 100_000,
                },
              ];
            },
          },
        }
      : null,
}));

const { dashboardDownloadsRoutes } = await import(
  "@rawkoon/api/routes/dashboard/downloads"
);

afterAll(() => mock.restore());

beforeEach(() => {
  clientEnabled = true;
  clientReachable = true;
  isAdmin = true;
});

const get = async (path = "/downloads/active") => {
  const res = await dashboardDownloadsRoutes.request(
    new Request(`http://localhost${path}`),
  );
  return { status: res.status, body: (await res.json()) as unknown };
};

describe("GET /downloads/active", () => {
  it("maps in-flight grabs to live progress for an admin", async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      enabled: true,
      connected: true,
      items: [
        {
          id: 4,
          media_id: 9,
          media_title: "Some Movie",
          progress: 0.25,
          download_speed: 1000,
          eta_seconds: 75,
        },
      ],
    });
  });

  it("reports an unreachable client instead of failing", async () => {
    clientReachable = false;
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toEqual({ enabled: true, connected: false, items: [] });
  });

  it("reports no client configured", async () => {
    clientEnabled = false;
    const { body } = await get();
    expect(body).toEqual({ enabled: false, connected: false, items: [] });
  });

  it("refuses a non-admin", async () => {
    isAdmin = false;
    const { status } = await get();
    expect(status).toBe(403);
  });
});

describe("GET /downloads/progress", () => {
  it("gives a non-admin percent only, with no titles", async () => {
    isAdmin = false;
    const { status, body } = await get("/downloads/progress");
    expect(status).toBe(200);
    expect(body).toEqual({
      items: [{ id: 4, media_id: 9, episode_id: null, progress: 0.25 }],
    });
  });
});
