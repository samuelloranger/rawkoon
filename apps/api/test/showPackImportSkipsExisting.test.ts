import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FakeQuery, fakeTables } from "./mocks/kysely";

const realDb = { ...(await import("@rawkoon/api/db/kysely")) };
const realScanner = {
  ...(await import("@rawkoon/api/utils/medias/mediainfoScanner")),
};
const realFs = { ...(await import("node:fs/promises")) };
let failSubtitleLinks = false;
mock.module("node:fs/promises", () => ({
  ...realFs,
  link: async (from: string, to: string) => {
    if (failSubtitleLinks && from.endsWith(".srt"))
      throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    return realFs.link(from, to);
  },
}));

type Ep = { id: number; season: number; episode: number; title: string | null };
const episodes: Ep[] = [
  { id: 101, season: 1, episode: 1, title: null },
  { id: 201, season: 2, episode: 1, title: null },
];
let filesFor: number[] = [];
let failUpsertFor: number | null = null;
const createdFiles: Array<{ episodeId: number; filePath: string }> = [];
const updatedFiles: unknown[] = [];
const historyUpdates: Record<string, unknown>[] = [];
const blocklisted: number[] = [];

mock.module(
  "@rawkoon/api/services/libraryAttention/audioLanguageAlert",
  () => ({
    syncAudioLanguageAlert: async () => {},
    syncSeasonAudioLanguageAlert: async () => {},
  }),
);
const existingFiles = (q: FakeQuery) =>
  // Only the pack's own check reads files by episode; the upgrade cleanup and owner lookups read by path.
  "episode_id is not" in q.where
    ? filesFor.map((episodeId) => ({
        episodeId,
        filePath: `/lib/${episodeId}.mkv`,
      }))
    : [];
mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select library_episodes": () => episodes,
    "select media_files": existingFiles,
    "insert media_files": (q) => {
      if (q.values.episode_id === failUpsertFor) throw new Error("db down");
      createdFiles.push({
        episodeId: q.values.episode_id as number,
        filePath: q.values.file_path as string,
      });
      return {};
    },
    "update media_files": (q) => {
      updatedFiles.push(q.values);
      return { id: 1 };
    },
    "update library_episodes": () => ({ id: 1 }),
    "update library_media": () => ({ id: 7 }),
    "update download_history": (q) => {
      historyUpdates.push(q.values);
      return { id: 1 };
    },
    "insert grab_blocklist": () => {
      blocklisted.push(1);
      return {};
    },
  }).db,
}));
mock.module("@rawkoon/api/utils/medias/mediainfoScanner", () => ({
  ...realScanner,
  scanMediaInfo: async () => null,
}));

const { postProcessSeasonPack } = await import(
  "@rawkoon/api/services/postProcessor/postProcessorSeasonPack"
);

afterAll(() => {
  mock.module("@rawkoon/api/db/kysely", () => realDb);
  mock.module("@rawkoon/api/utils/medias/mediainfoScanner", () => realScanner);
});

const adapter = (dir: string) =>
  new Proxy(
    {
      type: "qbittorrent",
      getTorrent: async () => ({
        contentPath: dir,
        savePath: dir,
        name: "pack",
        ratio: 0,
        seedingTimeSecs: 0,
      }),
    },
    { get: (t, k) => (t as never)[k] ?? (async () => undefined) },
  ) as never;

function run(isUpgrade: boolean) {
  const root = mkdtempSync(join(tmpdir(), "pack-"));
  const dl = join(root, "dl");
  mkdirSync(dl, { recursive: true });
  writeFileSync(join(dl, "Show.S01E01.1080p.mkv"), "a");
  writeFileSync(join(dl, "Show.S02E01.1080p.mkv"), "b");
  return postProcessSeasonPack(
    1,
    {
      id: 1,
      media: {
        id: 7,
        type: "show",
        title: "Show",
        year: 2020,
        tmdbStatus: null,
      },
      episode: null,
      season: null,
      torrentHash: "abc",
      indexer: null,
      releaseTitle: "Show.S01-S02.COMPLETE.1080p",
      qualityParsed: null,
      isUpgrade,
    },
    {
      showsLibraryPath: join(root, "lib"),
      episodeTemplate:
        "{show}/Season {season}/{show} - S{season:02}E{episode:02}",
      fileOperation: "hardlink",
      seedSweepEnabled: true,
    },
    "hardlink",
    adapter(dl),
  );
}

beforeEach(() => {
  filesFor = [];
  failUpsertFor = null;
  failSubtitleLinks = false;
  createdFiles.length = 0;
  updatedFiles.length = 0;
  historyUpdates.length = 0;
  blocklisted.length = 0;
});

describe("show-level pack import", () => {
  it("leaves an episode that already has a file alone and imports the rest", async () => {
    filesFor = [101];
    const result = await run(false);
    expect(result).toMatchObject({ success: true, episodeCount: 1 });
    expect(createdFiles.map((f) => f.episodeId)).toEqual([201]);
    expect(updatedFiles).toHaveLength(0);
  });

  it("imports nothing when every episode already has a file", async () => {
    filesFor = [101, 201];
    const result = await run(false);
    // A harmless duplicate: a skip, not a failure, so no failure notice or attention alert.
    expect(result).toMatchObject({
      success: true,
      skipped: true,
      skipReason: "all-episodes-present",
    });
    expect(createdFiles).toHaveLength(0);
    expect(blocklisted).toHaveLength(0);
    expect(result).toMatchObject({ destinationPath: "/lib/101.mkv" });
    // The outcome is returned; finishPostProcess records it.
    expect(historyUpdates).toEqual([]);
  });

  it("replaces existing files for an upgrade", async () => {
    filesFor = [101, 201];
    const result = await run(true);
    expect(result).toMatchObject({ success: true, episodeCount: 2 });
  });

  it("imports subtitles shipped with each episode, including a Subs folder", async () => {
    const root = mkdtempSync(join(tmpdir(), "pack-subs-"));
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    mkdirSync(join(dl, "Subs", "English"), { recursive: true });
    writeFileSync(join(dl, "Show.S01E01.1080p.mkv"), "e1");
    writeFileSync(join(dl, "Show.S02E01.1080p.mkv"), "e2");
    writeFileSync(join(dl, "Subs", "English", "Show.S01E01.srt"), "e1 sub");
    writeFileSync(join(dl, "Show.S02E01.1080p.en.srt"), "e2 sub");

    const result = await postProcessSeasonPack(
      1,
      {
        id: 1,
        media: {
          id: 7,
          type: "show",
          title: "Show",
          year: 2020,
          tmdbStatus: null,
        },
        episode: null,
        season: null,
        torrentHash: "abc",
        indexer: null,
        releaseTitle: "Show.S01-S02.COMPLETE.1080p",
        qualityParsed: null,
        isUpgrade: false,
      },
      {
        showsLibraryPath: lib,
        episodeTemplate:
          "{show}/Season {season}/{show} - S{season:02}E{episode:02}",
        fileOperation: "hardlink",
        seedSweepEnabled: true,
      },
      "hardlink",
      adapter(dl),
    );

    expect(result).toMatchObject({ success: true, episodeCount: 2 });
    expect(
      readFileSync(
        join(lib, "Show", "Season 1", "Show - S01E01.english.srt"),
        "utf8",
      ),
    ).toBe("e1 sub");
    expect(
      readFileSync(
        join(lib, "Show", "Season 2", "Show - S02E01.en.srt"),
        "utf8",
      ),
    ).toBe("e2 sub");
    expect(existsSync(join(dl, "Show.S02E01.1080p.en.srt"))).toBe(true);
  });

  it("detaches old episode subtitles on upgrade and imports the new ones", async () => {
    const root = mkdtempSync(join(tmpdir(), "pack-upgrade-subs-"));
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    mkdirSync(dl, { recursive: true });
    mkdirSync(join(lib, "Show", "Season 1"), { recursive: true });
    writeFileSync(join(lib, "Show", "Season 1", "Show - S01E01.mkv"), "old");
    writeFileSync(
      join(lib, "Show", "Season 1", "Show - S01E01.en.srt"),
      "old sub",
    );
    writeFileSync(join(dl, "Show.S01E01.1080p.mkv"), "new");
    writeFileSync(join(dl, "Show.S01E01.1080p.en.srt"), "new sub");

    const result = await postProcessSeasonPack(
      1,
      {
        id: 1,
        media: {
          id: 7,
          type: "show",
          title: "Show",
          year: 2020,
          tmdbStatus: null,
        },
        episode: null,
        season: 1,
        torrentHash: "abc",
        indexer: null,
        releaseTitle: "Show.S01.COMPLETE.1080p",
        qualityParsed: null,
        isUpgrade: true,
      },
      {
        showsLibraryPath: lib,
        episodeTemplate:
          "{show}/Season {season}/{show} - S{season:02}E{episode:02}",
        fileOperation: "hardlink",
        seedSweepEnabled: true,
      },
      "hardlink",
      adapter(dl),
    );

    expect(result).toMatchObject({ success: true, episodeCount: 1 });
    expect(
      readFileSync(join(lib, "Show", "Season 1", "Show - S01E01.mkv"), "utf8"),
    ).toBe("new");
    expect(
      readFileSync(
        join(lib, "Show", "Season 1", "Show - S01E01.en.srt.rawkoon-old"),
        "utf8",
      ),
    ).toBe("old sub");
    expect(
      readFileSync(
        join(lib, "Show", "Season 1", "Show - S01E01.en.srt"),
        "utf8",
      ),
    ).toBe("new sub");
  });

  it("detaches old episode subtitles before an upgrade even when the row upsert fails", async () => {
    const root = mkdtempSync(join(tmpdir(), "pack-upsert-fail-"));
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    mkdirSync(dl, { recursive: true });
    mkdirSync(join(lib, "Show", "Season 1"), { recursive: true });
    writeFileSync(join(lib, "Show", "Season 1", "Show - S01E01.mkv"), "old");
    writeFileSync(
      join(lib, "Show", "Season 1", "Show - S01E01.en.srt"),
      "old sub",
    );
    writeFileSync(join(dl, "Show.S01E01.1080p.mkv"), "new");
    failUpsertFor = 101;

    await postProcessSeasonPack(
      1,
      {
        id: 1,
        media: {
          id: 7,
          type: "show",
          title: "Show",
          year: 2020,
          tmdbStatus: null,
        },
        episode: null,
        season: 1,
        torrentHash: "abc",
        indexer: null,
        releaseTitle: "Show.S01.COMPLETE.1080p",
        qualityParsed: null,
        isUpgrade: true,
      },
      {
        showsLibraryPath: lib,
        episodeTemplate:
          "{show}/Season {season}/{show} - S{season:02}E{episode:02}",
        fileOperation: "hardlink",
        seedSweepEnabled: true,
      },
      "hardlink",
      adapter(dl),
    );

    expect(
      readFileSync(join(lib, "Show", "Season 1", "Show - S01E01.mkv"), "utf8"),
    ).toBe("new");
    expect(
      existsSync(join(lib, "Show", "Season 1", "Show - S01E01.en.srt")),
    ).toBe(false);
    expect(
      existsSync(
        join(lib, "Show", "Season 1", "Show - S01E01.en.srt.rawkoon-old"),
      ),
    ).toBe(true);
  });

  it("imports Subs subtitles for absolute-numbered season packs", async () => {
    const root = mkdtempSync(join(tmpdir(), "pack-absolute-"));
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    mkdirSync(join(dl, "Subs"), { recursive: true });
    writeFileSync(join(dl, "Show - 01 [1080p].mkv"), "e1");
    writeFileSync(join(dl, "Show - 02 [1080p].mkv"), "e2");
    writeFileSync(join(dl, "Subs", "Show - 01.en.srt"), "e1 sub");

    const result = await postProcessSeasonPack(
      1,
      {
        id: 1,
        media: {
          id: 7,
          type: "show",
          title: "Show",
          year: 2020,
          tmdbStatus: null,
        },
        episode: null,
        season: null,
        torrentHash: "abc",
        indexer: null,
        releaseTitle: "Show.S01-S02.COMPLETE.1080p",
        qualityParsed: null,
        isUpgrade: false,
      },
      {
        showsLibraryPath: lib,
        episodeTemplate:
          "{show}/Season {season}/{show} - S{season:02}E{episode:02}",
        fileOperation: "hardlink",
        seedSweepEnabled: true,
      },
      "hardlink",
      adapter(dl),
    );

    expect(result).toMatchObject({ success: true, episodeCount: 2 });
    expect(
      readFileSync(
        join(lib, "Show", "Season 1", "Show - S01E01.en.srt"),
        "utf8",
      ),
    ).toBe("e1 sub");
  });

  it("keeps importing videos when a subtitle link fails", async () => {
    const root = mkdtempSync(join(tmpdir(), "pack-sub-fail-"));
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    mkdirSync(dl, { recursive: true });
    writeFileSync(join(dl, "Show.S01E01.1080p.mkv"), "e1");
    writeFileSync(join(dl, "Show.S01E01.1080p.en.srt"), "e1 sub");
    failSubtitleLinks = true;

    const result = await postProcessSeasonPack(
      1,
      {
        id: 1,
        media: {
          id: 7,
          type: "show",
          title: "Show",
          year: 2020,
          tmdbStatus: null,
        },
        episode: null,
        season: 1,
        torrentHash: "abc",
        indexer: null,
        releaseTitle: "Show.S01.COMPLETE.1080p",
        qualityParsed: null,
        isUpgrade: false,
      },
      {
        showsLibraryPath: lib,
        episodeTemplate:
          "{show}/Season {season}/{show} - S{season:02}E{episode:02}",
        fileOperation: "hardlink",
        seedSweepEnabled: true,
      },
      "hardlink",
      adapter(dl),
    );

    expect(result).toMatchObject({ success: true, episodeCount: 1 });
    expect(existsSync(join(lib, "Show", "Season 1", "Show - S01E01.mkv"))).toBe(
      true,
    );
    expect(
      existsSync(join(lib, "Show", "Season 1", "Show - S01E01.en.srt")),
    ).toBe(false);
    expect(existsSync(join(dl, "Show.S01E01.1080p.en.srt"))).toBe(true);
  });
});
