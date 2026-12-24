import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeKysely } from "../../test/mocks/kysely";

const rawRows = [{ id: 1, tmdbId: 238, type: "movie" }];
const upsert = mock(async (): Promise<unknown[]> => []);
const { db, queries } = fakeKysely(async (q) =>
  q.sql.includes("LEFT JOIN LATERAL") ? rawRows : upsert(),
);

mock.module("@rawkoon/api/db/kysely", () => ({ db }));

const { writeLocalizedTitles, findMediaNeedingLocalizedTitles } = await import(
  "@rawkoon/api/services/localizedTitleSync"
);

const writes = () => queries.filter((q) => q.sql.startsWith("insert into"));

describe("writeLocalizedTitles", () => {
  beforeEach(() => {
    queries.length = 0;
    upsert.mockClear();
  });

  it("upserts one row per supported language", async () => {
    await writeLocalizedTitles(7, {
      englishTitle: "The Godfather",
      originalTitle: "The Godfather",
      originalLanguage: "en",
      translations: [{ language_code: "fr", title: "Le Parrain" }],
    });

    expect(writes()).toHaveLength(2);
    const fr = writes().find((q) => q.parameters.includes("fr"));
    // The insert values, then the same title and sort title again for the conflict update.
    expect(fr?.parameters).toEqual([
      7,
      "fr",
      "Le Parrain",
      "Parrain",
      expect.any(Date),
      "Le Parrain",
      "Parrain",
      expect.any(Date),
    ]);
    expect(fr?.sql).toContain("on conflict");
    expect(fr?.sql).toContain("do update set");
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
    queries.length = 0;
  });

  it("returns the rows the query selects", async () => {
    const rows = await findMediaNeedingLocalizedTitles(50);
    expect(rows).toEqual([{ id: 1, tmdbId: 238, type: "movie" }]);
    expect(queries).toHaveLength(1);
  });
});
