import { describe, expect, it, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

const rows = [
  {
    // Unchanged on disk, tracks stored, tags/format never derived.
    id: 1,
    filePath: "/lib/a.mkv",
    fileName: "Movie.2020.VFQ.mkv", // ignored: tags come from tracks
    sizeBytes: 10n,
    fileMtimeMs: 5n,
    audioTracks: [
      {
        index: 0,
        language: "fr",
        language_name: "French",
        title: null,
        codec: "AC3",
        channels: 6,
        channel_layout: "5.1",
        bitrate_kbps: 448,
        default: true,
        forced: false,
      },
    ],
    languageTags: [] as string[],
    audioFormat: null as string | null,
  },
  {
    // Unchanged and complete: left alone.
    id: 2,
    filePath: "/lib/b.mkv",
    fileName: "b.mkv",
    sizeBytes: 10n,
    fileMtimeMs: 5n,
    audioTracks: [],
    languageTags: ["EN"],
    audioFormat: "AAC",
  },
];
const updates: FakeQuery[] = [];
const scanMediaInfo = mock(async () => null);

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select media_files": (query) => {
      if (query.sql.includes("count(")) return { n: rows.length };
      // The second page is past the end.
      return "id >" in query.where ? [] : rows;
    },
    "update media_files": (query) => {
      updates.push(query);
      return { id: query.where.id };
    },
  }).db,
}));
mock.module("node:fs/promises", () => ({
  stat: async () => ({
    isFile: () => true,
    size: 10n,
    mtimeMs: 5n,
    dev: 1n,
    ino: 2n,
  }),
}));
mock.module("@rawkoon/api/utils/medias/mediainfoScanner", () => ({
  remapPath: (p: string) => p,
  scanMediaInfo,
}));

const { processLibraryReindexLanguagesJob } = await import(
  "./libraryReindexLanguagesWorker"
);

describe("processLibraryReindexLanguagesJob", () => {
  it("fills missing audio fields on unchanged files from stored tracks, without re-probing", async () => {
    const result = await processLibraryReindexLanguagesJob({
      updateProgress: async () => {},
    } as never);
    expect(scanMediaInfo).not.toHaveBeenCalled();
    expect(
      updates.map((query) => ({ where: query.where, values: query.values })),
    ).toEqual([
      {
        where: { id: 1 },
        values: { language_tags: ["FR"], audio_format: "AC3" },
      },
    ]);
    expect(result).toEqual({ updated: 1, skipped: 1, errors: 0 });
  });
});
