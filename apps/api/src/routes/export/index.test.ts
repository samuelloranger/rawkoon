import { beforeEach, describe, expect, it, mock } from "bun:test";
import { Hono } from "hono";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";
import type { ExportLibraryResponse } from "@rawkoon/shared/types";

let rows: unknown[] = [];
const queries: FakeQuery[] = [];
const { db } = fakeTables({
  "select users": () => findUser(),
  "select library_media": (query) => {
    queries.push(query);
    return rows as object[];
  },
});
const okKey = { valid: true, key: { referenceId: "u1" } };
const verifyApiKey = mock(async (_args: unknown) => okKey as unknown);
const findUser = mock(async () => ({ is_admin: true }));

mock.module("@rawkoon/api/db/kysely", () => ({ db }));
mock.module("@rawkoon/api/lib/apiKeyApi", () => ({
  apiKeyApi: { verifyApiKey },
}));

const { exportRoutes } = await import("./index");
const app = new Hono().route("/api/export", exportRoutes);

const get = (path: string, key: string | null = "k") =>
  app.request(
    new Request(`http://localhost/api/export${path}`, {
      headers: key ? { "x-api-key": key } : {},
    }),
  );

const updatedAt = new Date("2026-01-02T03:04:05.000Z");

const baseRow = {
  tmdb_id: 10,
  original_title: "Orig",
  original_language: "fr",
  year: 2020,
  overview: "Stored overview",
  poster_url: "/stored.jpg",
  overrides: null,
  updated_at: updatedAt,
  files: [],
  episodes: [],
  downloads: [],
};

const fileRow = {
  id: 7,
  episode_id: null,
  file_path: "/lib/a.mkv",
  file_name: "a.mkv",
  size_bytes: "9007199254740993",
  duration_secs: 60,
  release_group: "GRP",
  source: "bluray",
  resolution: 1080,
  video_codec: "h264",
  video_profile: null,
  hdr_format: null,
  bit_depth: 8,
  width: 1920,
  height: 1080,
  frame_rate: 24,
  audio_format: "aac",
  audio_tracks: [{ lang: "fr" }],
  subtitle_tracks: [],
  language_tags: ["fr"],
  season: null,
  episode: null,
};

describe("Export API", () => {
  beforeEach(() => {
    queries.length = 0;
    rows = [];
    verifyApiKey.mockClear();
    verifyApiKey.mockImplementation(async () => okKey);
    findUser.mockImplementation(async () => ({ is_admin: true }));
  });

  it("rejects a missing api key", async () => {
    const res = await get("/library", null);
    expect(res.status).toBe(401);
    expect(queries).toHaveLength(0);
  });

  it("rejects an invalid api key", async () => {
    verifyApiKey.mockImplementation(async () => ({ valid: false, key: null }));
    const res = await get("/library");
    expect(res.status).toBe(401);
  });

  it("rejects a valid key owned by a non-admin", async () => {
    findUser.mockImplementation(async () => ({ is_admin: false }));
    const res = await get("/library");
    expect(res.status).toBe(403);
    expect(queries).toHaveLength(0);
  });

  it("rejects an out-of-range limit", async () => {
    const res = await get("/library?limit=101");
    expect(res.status).toBe(400);
  });

  it("maps a movie with overrides, string size and no episodes", async () => {
    rows = [
      {
        ...baseRow,
        id: 1,
        type: "movie",
        title: "Stored",
        overrides: { title: "Override", year: 1999, poster_url: "/o.jpg" },
        files: [fileRow],
        downloads: [
          {
            release_title: "Rel.Name",
            torrent_hash: "abc",
            indexer: "idx",
            season: null,
            episode_id: null,
            completed_at: "2026-01-02T03:04:05",
          },
        ],
      },
    ];

    const body = (await (
      await get("/library")
    ).json()) as ExportLibraryResponse;
    expect(body).toMatchObject({ page: 1, limit: 50, has_more: false });
    const [item] = body.items;
    expect(item).toMatchObject({
      id: 1,
      tmdb_id: 10,
      type: "movie",
      title: "Override",
      year: 1999,
      poster_url: "/o.jpg",
      overview: "Stored overview",
      original_title: "Orig",
      updated_at: updatedAt.toISOString(),
      episodes: [],
    });
    expect(item.files[0]).toMatchObject({
      size_bytes: "9007199254740993",
      season: null,
      episode: null,
      language_tags: ["fr"],
    });
    expect(item.downloads[0]).toMatchObject({
      release_title: "Rel.Name",
      completed_at: updatedAt.toISOString(),
    });
  });

  it("maps show episodes and file season/episode", async () => {
    rows = [
      {
        ...baseRow,
        id: 2,
        type: "show",
        title: "Show",
        files: [{ ...fileRow, episode_id: 5, season: 2, episode: 3 }],
        episodes: [
          {
            id: 5,
            season: 2,
            episode: 3,
            air_date: "2024-05-06",
            status: "downloaded",
          },
        ],
      },
    ];

    const [item] = (
      (await (await get("/library")).json()) as ExportLibraryResponse
    ).items;
    expect(item.files[0]).toMatchObject({
      episode_id: 5,
      season: 2,
      episode: 3,
    });
    expect(item.episodes).toEqual([
      {
        id: 5,
        season: 2,
        episode: 3,
        air_date: "2024-05-06",
        status: "downloaded",
      },
    ]);
  });

  it("paginates and reports has_more from the extra row", async () => {
    rows = [1, 2, 3].map((id) => ({
      ...baseRow,
      id,
      type: "movie",
      title: `T${id}`,
    }));

    const body = (await (
      await get("/library?page=3&limit=2")
    ).json()) as ExportLibraryResponse;
    expect(body.items.map((i: { id: number }) => i.id)).toEqual([1, 2]);
    expect(body.has_more).toBe(true);
    expect(body).toMatchObject({ page: 3, limit: 2 });
    expect(queries[0]?.parameters.slice(-2)).toEqual([3, 4]);
  });
});
