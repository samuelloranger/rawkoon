import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fakeTables } from "./mocks/kysely";
import { toColumns } from "./mocks/rows";

type FileRow = {
  id: number;
  mediaId: number;
  episodeId: number | null;
  filePath: string;
};

const realDb = { ...(await import("@rawkoon/api/db/kysely")) };
let settingsRow: Record<string, unknown>;
let rows: FileRow[] = [];
let nextId = 1;
let contentDir = "";
let failUpsert = false;

mock.module(
  "@rawkoon/api/services/libraryAttention/audioLanguageAlert",
  () => ({
    syncAudioLanguageAlert: async () => {},
    syncSeasonAudioLanguageAlert: async () => {},
  }),
);
mock.module("@rawkoon/api/services/seeding/importSeedRule", () => ({
  loadImportSeedRules: async () => [],
}));
mock.module("@rawkoon/api/utils/medias/mediainfoScanner", () => ({
  remapPath: (p: string) => p,
  scanMediaInfo: async () => null,
}));
mock.module("@rawkoon/api/services/downloadClient/registry", () => ({
  resolveActiveAdapter: async () => ({
    adapter: {
      type: "qbittorrent",
      getTorrent: async () => ({
        contentPath: contentDir,
        savePath: contentDir,
        name: "release",
        ratio: 0,
        seedingTimeSecs: 0,
      }),
      listTorrents: async () => [],
      remove: async () => {},
    },
  }),
}));
mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select media_settings": () =>
      settingsRow ? toColumns(settingsRow) : null,
    "select media_files": (q) => {
      if ("file_path" in q.where) {
        return rows
          .filter((row) => row.filePath === q.where.file_path)
          .map((row) => ({ id: row.id }));
      }
      if ("id !=" in q.where) {
        return rows
          .filter(
            (row) =>
              row.mediaId === q.where.media_id &&
              row.episodeId == null &&
              row.id !== q.where["id !="],
          )
          .map((row) => ({ id: row.id, filePath: row.filePath }));
      }
      if ("episode_id is null" in q.where) {
        return rows
          .filter(
            (row) => row.mediaId === q.where.media_id && row.episodeId == null,
          )
          .map((row) => ({ id: row.id, filePath: row.filePath }));
      }
      return [];
    },
    "insert media_files": (q) => {
      if (failUpsert) throw new Error("db down");
      const id = nextId++;
      rows.push({
        id,
        mediaId: q.values.media_id as number,
        episodeId: (q.values.episode_id as number | null) ?? null,
        filePath: q.values.file_path as string,
      });
      return { id };
    },
    "update media_files": (q) => {
      if (failUpsert) throw new Error("db down");
      const row = rows.find((r) => r.id === q.where.id);
      if (row && typeof q.values.file_path === "string")
        row.filePath = q.values.file_path;
      return { id: q.where.id };
    },
    "delete media_files": (q) => {
      const ids = q.where["id in"] as number[];
      rows = rows.filter((row) => !ids.includes(row.id));
      return ids.map((id) => ({ id }));
    },
    "update library_media": () => ({ id: 42 }),
    "update library_episodes": () => ({ id: 1 }),
    "select library_episodes": () => null,
  }).db,
}));

const { postProcess } = await import(
  "@rawkoon/api/services/postProcessor/postProcessorSingle"
);

afterAll(() => {
  mock.module("@rawkoon/api/db/kysely", () => realDb);
});

let root: string;
let lib: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "postprocess-sidecars-"));
  lib = join(root, "lib");
  mkdirSync(lib, { recursive: true });
  contentDir = join(root, "dl");
  mkdirSync(contentDir, { recursive: true });
  rows = [];
  nextId = 1;
  failUpsert = false;
  settingsRow = {
    postProcessingEnabled: true,
    fileOperation: "hardlink",
    moviesLibraryPath: lib,
    showsLibraryPath: null,
    movieTemplate: "{title} ({year})",
    episodeTemplate: "",
    seedSweepEnabled: true,
  };
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function seedDownload(files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    const path = join(contentDir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

function run(isUpgrade: boolean) {
  return postProcess({
    id: 1,
    isUpgrade,
    failed: false,
    completedAt: new Date(),
    torrentHash: "abc",
    releaseTitle: "Movie.2020.1080p.WEB-DL",
    qualityParsed: null,
    episode: null,
    media: {
      id: 42,
      type: "movie",
      title: "Movie",
      year: 2020,
      tmdbStatus: null,
    },
  } as never);
}

describe("single-file import subtitle sidecars", () => {
  it("imports subtitles shipped with the video next to it", async () => {
    seedDownload({
      "Movie.2020.1080p.WEB-DL.mkv": "video",
      "Movie.2020.1080p.WEB-DL.en.srt": "en",
      "Movie.2020.1080p.WEB-DL.fr.forced.srt": "fr",
      "Subs/English/Movie.2020.1080p.WEB-DL.srt": "subs folder",
    });

    const result = await run(false);

    expect(result).toMatchObject({
      success: true,
      destinationPath: join(lib, "Movie (2020).mkv"),
    });
    expect(readFileSync(join(lib, "Movie (2020).mkv"), "utf8")).toBe("video");
    expect(readFileSync(join(lib, "Movie (2020).en.srt"), "utf8")).toBe("en");
    expect(readFileSync(join(lib, "Movie (2020).fr.forced.srt"), "utf8")).toBe(
      "fr",
    );
    expect(existsSync(join(lib, "Movie (2020).english.srt"))).toBe(true);
  });

  it("sets aside the old release's subtitles on an in-place upgrade and imports the new ones", async () => {
    writeFileSync(join(lib, "Movie (2020).mkv"), "old video");
    writeFileSync(join(lib, "Movie (2020).en.srt"), "old subtitle");
    rows = [
      {
        id: 1,
        mediaId: 42,
        episodeId: null,
        filePath: join(lib, "Movie (2020).mkv"),
      },
    ];
    nextId = 2;
    seedDownload({
      "Movie.2020.1080p.WEB-DL.mkv": "new video",
      "Movie.2020.1080p.WEB-DL.en.srt": "new subtitle",
    });

    const result = await run(true);

    expect(result).toMatchObject({ success: true });
    expect(readFileSync(join(lib, "Movie (2020).mkv"), "utf8")).toBe(
      "new video",
    );
    expect(readFileSync(join(lib, "Movie (2020).en.srt"), "utf8")).toBe(
      "new subtitle",
    );
    expect(
      readFileSync(join(lib, "Movie (2020).en.srt.rawkoon-old"), "utf8"),
    ).toBe("old subtitle");
  });

  it("sets aside an old release's subtitles at its old path and leaves no orphan", async () => {
    writeFileSync(join(lib, "Old Movie (2020).mkv"), "old video");
    writeFileSync(join(lib, "Old Movie (2020).en.srt"), "old subtitle");
    rows = [
      {
        id: 1,
        mediaId: 42,
        episodeId: null,
        filePath: join(lib, "Old Movie (2020).mkv"),
      },
    ];
    nextId = 2;
    seedDownload({
      "Movie.2020.1080p.WEB-DL.mkv": "new video",
      "Movie.2020.1080p.WEB-DL.en.srt": "new subtitle",
    });

    const result = await run(true);

    expect(result).toMatchObject({ success: true });
    expect(existsSync(join(lib, "Old Movie (2020).mkv"))).toBe(false);
    expect(existsSync(join(lib, "Old Movie (2020).en.srt"))).toBe(false);
    expect(
      readFileSync(join(lib, "Old Movie (2020).en.srt.rawkoon-old"), "utf8"),
    ).toBe("old subtitle");
    expect(readFileSync(join(lib, "Movie (2020).mkv"), "utf8")).toBe(
      "new video",
    );
    expect(readFileSync(join(lib, "Movie (2020).en.srt"), "utf8")).toBe(
      "new subtitle",
    );
  });

  it("detaches old subtitles before replacing even when the media row upsert fails", async () => {
    writeFileSync(join(lib, "Movie (2020).mkv"), "old video");
    writeFileSync(join(lib, "Movie (2020).en.srt"), "old subtitle");
    rows = [
      {
        id: 1,
        mediaId: 42,
        episodeId: null,
        filePath: join(lib, "Movie (2020).mkv"),
      },
    ];
    nextId = 2;
    failUpsert = true;
    seedDownload({
      "Movie.2020.1080p.WEB-DL.mkv": "new video",
      "Movie.2020.1080p.WEB-DL.en.srt": "new subtitle",
    });

    const result = await run(true);

    expect(result).toMatchObject({ success: true });
    expect(readFileSync(join(lib, "Movie (2020).mkv"), "utf8")).toBe(
      "new video",
    );
    expect(
      readFileSync(join(lib, "Movie (2020).en.srt.rawkoon-old"), "utf8"),
    ).toBe("old subtitle");
    expect(readFileSync(join(lib, "Movie (2020).en.srt"), "utf8")).toBe(
      "new subtitle",
    );
  });

  it("leaves a subtitle another video claims during an upgrade", async () => {
    writeFileSync(join(lib, "Movie (2020).mkv"), "old video");
    writeFileSync(join(lib, "Movie (2020).fr.mkv"), "other video");
    writeFileSync(join(lib, "Movie (2020).fr.srt"), "other subtitle");
    rows = [
      {
        id: 1,
        mediaId: 42,
        episodeId: null,
        filePath: join(lib, "Movie (2020).mkv"),
      },
    ];
    nextId = 2;
    seedDownload({ "Movie.2020.1080p.WEB-DL.mkv": "new video" });

    const result = await run(true);

    expect(result).toMatchObject({ success: true });
    expect(readFileSync(join(lib, "Movie (2020).fr.srt"), "utf8")).toBe(
      "other subtitle",
    );
    expect(existsSync(join(lib, "Movie (2020).fr.srt.rawkoon-old"))).toBe(
      false,
    );
  });
});
