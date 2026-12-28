import { describe, it, expect, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "./mocks/kysely";

// A show that is still airing on TMDB can be fully downloaded; the health page
// must flag it like any other downloaded title that has no files.

const seenWheres: unknown[] = [];

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select app_settings": () => ({ booksEnabled: false }),
    "select library_media": (q: FakeQuery) => {
      // Only the "downloaded without files" collector pages by status.
      if (q.where.status !== "downloaded" || q.where["id >"] !== undefined) {
        return [];
      }
      seenWheres.push(q.where);
      return {
        id: 1,
        tmdbId: 10,
        type: "show",
        title: "Airing show",
        fileCount: 0,
      };
    },
  }).db,
}));
mock.module("@rawkoon/api/db", () => ({
  prisma: {
    integration: { findFirst: () => Promise.resolve(null) },
  },
}));

const { collectLibraryIntegrityIssues } = await import(
  "@rawkoon/api/services/libraryIntegrity/libraryIntegrityCollectors"
);

describe("downloaded media without files", () => {
  it("selects every downloaded item, with no airing exclusion", async () => {
    const { issues } = await collectLibraryIntegrityIssues();
    expect(seenWheres).toEqual([{ status: "downloaded" }]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      kind: "downloaded_media_without_files",
      media_id: 1,
    });
  });
});
