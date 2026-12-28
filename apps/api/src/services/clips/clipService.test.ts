import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { link, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeTables } from "../../../test/mocks/kysely";

const base = await mkdtemp(join(tmpdir(), "clipsvc-"));
Bun.env.IMAGE_STORAGE_DIR = join(base, "data", "images");
const root = join(base, "data", "clips");

type Clip = {
  id: number;
  kind: string;
  mediaId: number;
  seasonNumber: number;
  status: string;
  sourceMediaFileId: number | null;
  sourceKey: string | null;
  updatedAt: Date;
};
let enabled = true;
let clips: Clip[] = [];
let nextId = 1;
// Library state, as the two reconcile queries see it.
let movieFiles: { id: number; mediaId: number; filePath: string }[] = [];
let seasonFiles: {
  id: number;
  filePath: string;
  episode: { mediaId: number; season: number; episode: number };
}[] = [];
const queued: number[] = [];
let seasonsInLibrary: { mediaId: number; season: number }[] = [];
let runningCount = 0;

mock.module("@rawkoon/api/services/queueService", () => ({
  clipsQueue: {
    add: async (_n: string, d: { clipId: number }) =>
      void queued.push(d.clipId),
    pause: async () => {},
    resume: async () => {},
  },
}));
const toRow = (c: Clip) => ({
  id: c.id,
  kind: c.kind,
  media_id: c.mediaId,
  season_number: c.seasonNumber,
  status: c.status,
  source_media_file_id: c.sourceMediaFileId,
  source_key: c.sourceKey,
  updated_at: c.updatedAt,
});
const camelOf = (key: string) =>
  key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const CLIP_COLUMNS = [
  "kind",
  "media_id",
  "season_number",
  "source_media_file_id",
  "source_key",
  "updated_at",
];

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select clip_settings": () => ({ enabled, paused: false }),
    "insert clip_settings": () => ({ enabled, paused: false }),
    "select media_settings": () => null,
    // The raw guard query has no table name the fake can read, so its name is empty.
    " ": () => null,
    "select media_files": (q) => {
      if (q.sql.includes("starts_with")) return null;
      if ("type" in q.where)
        return movieFiles.map((f) => ({
          id: f.id,
          media_id: f.mediaId,
          file_path: f.filePath,
        }));
      if ("season >=" in q.where)
        return seasonFiles.map((f) => ({
          id: f.id,
          file_path: f.filePath,
          media_id: f.episode.mediaId,
          season: f.episode.season,
        }));
      const ids = (q.where["id in"] ?? []) as number[];
      return [...movieFiles, ...seasonFiles]
        .filter((f) => ids.includes(f.id))
        .map((f) => ({ id: f.id, file_path: f.filePath }));
    },
    "select library_episodes": () =>
      seasonsInLibrary.map((e) => ({ media_id: e.mediaId, season: e.season })),
    "select preview_clips": (q) => {
      if (q.sql.includes("count(")) return { count: runningCount };
      const rows =
        "status" in q.where
          ? clips.filter((c) => c.status === q.where.status)
          : clips;
      return rows.map(toRow);
    },
    "insert preview_clips": (q) => {
      // Each row contributes one value per column, in order.
      for (let i = 0; i < q.parameters.length; i += CLIP_COLUMNS.length) {
        const row = Object.fromEntries(
          CLIP_COLUMNS.map((c, j) => [c, q.parameters[i + j]]),
        );
        clips.push({
          id: nextId++,
          kind: row.kind as string,
          mediaId: row.media_id as number,
          seasonNumber: row.season_number as number,
          sourceMediaFileId: row.source_media_file_id as number | null,
          sourceKey: row.source_key as string | null,
          status: "queued",
          updatedAt: new Date(),
        });
      }
      return null;
    },
    "update preview_clips": (q) => {
      const rows = clips.filter(
        (c) =>
          ("id" in q.where ? c.id === q.where.id : true) &&
          ("status" in q.where ? c.status === q.where.status : true) &&
          ("updated_at <" in q.where
            ? c.updatedAt < (q.where["updated_at <"] as Date)
            : true),
      );
      for (const r of rows) {
        Object.assign(r, { updatedAt: new Date() });
        for (const [key, value] of Object.entries(q.values))
          Object.assign(r, { [camelOf(key)]: value });
      }
      return rows.map((r) => ({ id: r.id }));
    },
    "delete preview_clips": (q) => {
      clips = "id" in q.where ? clips.filter((c) => c.id !== q.where.id) : [];
      return null;
    },
  }).db,
}));

const svc = await import("@rawkoon/api/services/clips/clipService");
const { sourceKeyFor } = await import(
  "@rawkoon/api/services/clips/clipPipeline"
);

afterAll(() => rm(base, { recursive: true, force: true }));

const done = (over: Partial<Clip>): Clip => ({
  id: nextId++,
  kind: "movie",
  mediaId: 1,
  seasonNumber: 0,
  status: "done",
  sourceMediaFileId: 1,
  sourceKey: sourceKeyFor("/lib/a.mkv"),
  updatedAt: new Date(),
  ...over,
});

beforeEach(async () => {
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  enabled = true;
  clips = [];
  nextId = 1;
  movieFiles = [];
  seasonFiles = [];
  queued.length = 0;
  seasonsInLibrary = [];
  runningCount = 0;
});

describe("reconcileClips", () => {
  it("does nothing while disabled", async () => {
    enabled = false;
    movieFiles = [{ id: 1, mediaId: 1, filePath: "/lib/a.mkv" }];
    await svc.reconcileClips();
    expect(clips).toEqual([]);
  });

  it("queues a movie and each regular season once, using the lowest episode's file", async () => {
    movieFiles = [
      { id: 1, mediaId: 1, filePath: "/lib/a.mkv" },
      { id: 2, mediaId: 1, filePath: "/lib/a-extra.mkv" },
    ];
    seasonFiles = [
      {
        id: 10,
        filePath: "/s/e01.mkv",
        episode: { mediaId: 2, season: 1, episode: 1 },
      },
      {
        id: 11,
        filePath: "/s/e02.mkv",
        episode: { mediaId: 2, season: 1, episode: 2 },
      },
      {
        id: 12,
        filePath: "/s/s2e01.mkv",
        episode: { mediaId: 2, season: 2, episode: 1 },
      },
    ];
    seasonsInLibrary = [
      { mediaId: 2, season: 1 },
      { mediaId: 2, season: 2 },
    ];
    await svc.reconcileClips();
    expect(
      clips.map((c) => [
        c.kind,
        c.mediaId,
        c.seasonNumber,
        c.sourceMediaFileId,
      ]),
    ).toEqual([
      ["movie", 1, 0, 1],
      ["season", 2, 1, 10],
      ["season", 2, 2, 12],
    ]);
    expect(queued).toEqual(clips.map((c) => c.id));
  });

  it("leaves a done clip alone when its source row is unchanged", async () => {
    movieFiles = [{ id: 1, mediaId: 1, filePath: "/lib/a.mkv" }];
    clips = [done({})];
    await svc.reconcileClips();
    expect(clips[0]?.status).toBe("done");
  });

  it("requeues when the source row is gone or its path changed (upgrade)", async () => {
    movieFiles = [{ id: 2, mediaId: 1, filePath: "/lib/a.2160p.mkv" }];
    clips = [done({ sourceMediaFileId: 1 })];
    await svc.reconcileClips();
    expect(clips[0]?.status).toBe("queued");

    clips = [
      done({ sourceMediaFileId: 2, sourceKey: sourceKeyFor("/lib/a.mkv") }),
    ];
    await svc.reconcileClips();
    expect(clips[0]?.status).toBe("queued");
  });

  it("deletes the file and row of a season that left the library, and orphan files with no row", async () => {
    movieFiles = [{ id: 1, mediaId: 1, filePath: "/lib/a.mkv" }];
    seasonsInLibrary = [{ mediaId: 2, season: 1 }];
    clips = [
      done({ id: 50, kind: "season", mediaId: 2, seasonNumber: 2 }),
      done({ id: 51, mediaId: 1 }),
      done({ id: 52, kind: "season", mediaId: 2, seasonNumber: 1 }),
    ];
    for (const n of [50, 51, 52])
      await writeFile(join(root, `clip-${n}.mp4`), "x");
    await writeFile(join(root, "clip-77.mp4"), "orphan");
    await writeFile(join(root, "other.mp4"), "foreign");
    await svc.reconcileClips();
    expect(clips.map((c) => c.id)).toEqual([51, 52]);
    expect((await readdir(root)).sort()).toEqual([
      "clip-51.mp4",
      "clip-52.mp4",
      "other.mp4",
    ]);
  });

  it("removes a movie clip file whose row is gone (title deleted, FK cascade)", async () => {
    clips = [];
    await writeFile(join(root, "clip-88.mp4"), "x");
    await svc.reconcileClips();
    expect(await readdir(root)).toEqual([]);
  });

  it("drops the row but never forces a non-plain file, and still finishes the sweep", async () => {
    const target = join(base, "media.mkv");
    await writeFile(target, "media");
    await link(target, join(root, "clip-30.mp4"));
    clips = [done({ id: 30, kind: "season", mediaId: 2, seasonNumber: 3 })];
    await writeFile(join(root, "clip-77.mp4"), "orphan");
    await svc.reconcileClips();
    expect(clips).toEqual([]);
    expect(await readdir(root)).toEqual(["clip-30.mp4"]);
  });

  it("keeps the clip of a title that is momentarily without files", async () => {
    clips = [done({ id: 40 })];
    seasonsInLibrary = [];
    await writeFile(join(root, "clip-40.mp4"), "x");
    await svc.reconcileClips();
    expect(clips).toHaveLength(1);
    expect(await readdir(root)).toEqual(["clip-40.mp4"]);
  });

  it("leaves a departed season's clip alone while it is being cut", async () => {
    seasonsInLibrary = [];
    clips = [done({ id: 60, kind: "season", mediaId: 2, seasonNumber: 4 })].map(
      (c) => ({ ...c, status: "running" }),
    );
    await writeFile(join(root, "clip-60.mp4"), "x");
    await svc.reconcileClips();
    expect(clips.map((c) => c.id)).toEqual([60]);
    expect(await readdir(root)).toEqual(["clip-60.mp4"]);
  });
});

describe("deleteAllClips", () => {
  it("is refused while clips are enabled", async () => {
    expect(await svc.deleteAllClips()).toEqual({
      ok: false,
      reason: "enabled",
    });
  });

  it("is refused while a clip is still running", async () => {
    enabled = false;
    runningCount = 1;
    clips = [done({ id: 61 })];
    await writeFile(join(root, "clip-61.mp4"), "abcd");
    expect(await svc.deleteAllClips()).toEqual({
      ok: false,
      reason: "running",
    });
    expect(clips).toHaveLength(1);
    expect(await readdir(root)).toEqual(["clip-61.mp4"]);
  });

  it("removes files and rows when disabled and reports the freed bytes", async () => {
    enabled = false;
    clips = [done({ id: 60 })];
    await writeFile(join(root, "clip-60.mp4"), "abcd");
    expect(await svc.deleteAllClips()).toEqual({
      ok: true,
      files: 1,
      bytes: 4,
    });
    expect(clips).toEqual([]);
  });
});

describe("requeueInterruptedClips", () => {
  const beforeBoot = new Date(Date.now() - 3_600_000);
  const boot = new Date(Date.now() - 60_000);

  it("puts a clip cut short by a restart back in line and enqueues it", async () => {
    clips = [
      { ...done({ id: 70 }), status: "running", updatedAt: beforeBoot },
      done({ id: 71 }),
    ];
    expect(await svc.requeueInterruptedClips(boot)).toBe(1);
    expect(clips.map((c) => [c.id, c.status])).toEqual([
      [70, "queued"],
      [71, "done"],
    ]);
    expect(queued).toEqual([70]);
  });

  it("leaves a clip this process already started", async () => {
    clips = [{ ...done({ id: 73 }), status: "running", updatedAt: new Date() }];
    expect(await svc.requeueInterruptedClips(boot)).toBe(0);
    expect(clips[0]?.status).toBe("running");
    expect(queued).toEqual([]);
  });

  it("requeues the row but enqueues nothing while clips are off", async () => {
    enabled = false;
    clips = [{ ...done({ id: 72 }), status: "running", updatedAt: beforeBoot }];
    expect(await svc.requeueInterruptedClips(boot)).toBe(1);
    expect(clips[0]?.status).toBe("queued");
    expect(queued).toEqual([]);
  });
});

describe("reconcileClips stale reset", () => {
  it("requeues a clip running for over 30 minutes and leaves a fresh one", async () => {
    clips = [
      {
        ...done({ id: 80 }),
        status: "running",
        updatedAt: new Date(Date.now() - 31 * 60_000),
      },
      { ...done({ id: 81 }), status: "running", updatedAt: new Date() },
    ];
    await svc.reconcileClips();
    expect(clips.map((c) => [c.id, c.status])).toEqual([
      [80, "queued"],
      [81, "running"],
    ]);
    expect(queued).toContain(80);
  });
});
