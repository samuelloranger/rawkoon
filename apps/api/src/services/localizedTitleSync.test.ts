import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeDb } from "../../test/mocks/prisma8";

const upsert = mock(async (_args: unknown): Promise<unknown> => ({}));
const queryRaw = mock(async (_sql: string, _params: unknown[]) => [
  { id: 1, tmdbId: 238, type: "movie" },
]);

const { db } = fakeDb(
  { LibraryMediaTitle: { upsert: (args) => upsert(args) } },
  { query: (sql, params) => queryRaw(sql, params) },
);
mock.module("@rawkoon/api/db/client", () => ({ db }));

const { writeLocalizedTitles, findMediaNeedingLocalizedTitles } = await import(
  "@rawkoon/api/services/localizedTitleSync"
);

type UpsertArg = {
  conflictOn: string[];
  create: {
    mediaId: number;
    language: string;
    title: string;
    sortTitle: string;
  };
  update: { title: string; sortTitle: string };
};

describe("writeLocalizedTitles", () => {
  beforeEach(() => {
    upsert.mockClear();
  });

  it("upserts one row per supported language", async () => {
    await writeLocalizedTitles(7, {
      englishTitle: "The Godfather",
      originalTitle: "The Godfather",
      originalLanguage: "en",
      translations: [{ language_code: "fr", title: "Le Parrain" }],
    });

    expect(upsert).toHaveBeenCalledTimes(2);
    const args = upsert.mock.calls.map(([arg]) => arg as UpsertArg);
    const fr = args.find((a) => a.create.language === "fr") as UpsertArg;
    expect(fr.conflictOn).toEqual(["mediaId", "language"]);
    expect(fr.create.mediaId).toBe(7);
    expect(fr.create.title).toBe("Le Parrain");
    expect(fr.create.sortTitle).toBe("Parrain");
    expect(fr.update.title).toBe("Le Parrain");
  });

  it("swallows database errors so the caller still succeeds", async () => {
    upsert.mockImplementationOnce(async () => {
      throw new Error("db down");
    });
    await expect(
      writeLocalizedTitles(7, {
        englishTitle: "Heat",
        originalTitle: "Heat",
        originalLanguage: "en",
        translations: [],
      }),
    ).resolves.toBeUndefined();
  });
});

describe("findMediaNeedingLocalizedTitles", () => {
  beforeEach(() => {
    queryRaw.mockClear();
  });

  it("returns the rows the query selects", async () => {
    const rows = await findMediaNeedingLocalizedTitles(50);
    expect(rows).toEqual([{ id: 1, tmdbId: 238, type: "movie" }]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });
});
