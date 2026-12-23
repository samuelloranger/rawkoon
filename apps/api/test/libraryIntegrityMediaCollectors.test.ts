import { describe, it, expect, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "./mocks/prisma8";

// A show that is still airing on TMDB can be fully downloaded; the health page
// must flag it like any other downloaded title that has no files.

const seenWheres: FakeQuery[] = [];
let downloadedPages = 0;

// Only the "downloaded without files" collector filters on status downloaded;
// it reads the first page only, then the collector stops on the empty page.
const { db } = fakeDb({
  AppSettings: { first: () => ({ booksEnabled: false }) },
  LibraryMedia: {
    all: (q: FakeQuery) => {
      if (q.eq.status !== "downloaded" || downloadedPages++ > 0) return [];
      seenWheres.push(q);
      return [
        { id: 1, tmdbId: 10, type: "show", title: "Airing show", files: 0 },
      ];
    },
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));
// integrationConfigCache still reads through prisma (Prisma 7).
mock.module("@rawkoon/api/db", () => ({
  prisma: { integration: { findFirst: () => Promise.resolve(null) } },
}));

const { collectLibraryIntegrityIssues } = await import(
  "@rawkoon/api/services/libraryIntegrity/libraryIntegrityCollectors"
);

describe("downloaded media without files", () => {
  it("selects every downloaded item, with no airing exclusion", async () => {
    const { issues } = await collectLibraryIntegrityIssues();
    expect(seenWheres).toHaveLength(1);
    expect(seenWheres[0]!.eq).toEqual({ status: "downloaded" });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      kind: "downloaded_media_without_files",
      media_id: 1,
    });
  });
});
