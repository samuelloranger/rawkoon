/**
 * Only a real Postgres proves the join, the COALESCE ordering and the
 * two-column search. Skips without a DATABASE_URL, matching the other
 * integration-mode suites here.
 */
import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test";
import { createKysely } from "../src/db/createKysely";
import { jsonb } from "../src/db/rows";

const hasDb = !!process.env.DATABASE_URL;

// test/preload.ts fakes the shared client, so a real connection is built here.
const db = createKysely(process.env.DATABASE_URL);
mock.module("@rawkoon/api/db/kysely", () => ({ db }));
const { queryLibraryList } = await import(
  "../src/services/library/libraryListQueries"
);

const TMDB_BASE = 991_000_000;
const ids: number[] = [];

const addMovie = (tmdbId: number, title: string) =>
  db
    .insertInto("library_media")
    .values({
      tmdb_id: tmdbId,
      type: "movie",
      title,
      list_title: title,
      updated_at: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();

const override = (overrides: { title?: string }) =>
  db
    .updateTable("library_media")
    .set({ overrides: jsonb(overrides), updated_at: new Date() })
    .where("id", "=", ids[0] as number)
    .execute();

const list = (titleLanguage: "en" | "fr", q: string) =>
  queryLibraryList({
    titleLanguage,
    q,
    sort_by: "title",
    sort_dir: "asc",
    page: 1,
    limit: 100,
  });

async function run(titleLanguage: "en" | "fr", q: string): Promise<number[]> {
  const { rows } = await list(titleLanguage, q);
  return rows.map((r) => r.id).filter((id) => ids.includes(id));
}

describe("localized library list query", () => {
  beforeAll(async () => {
    if (!hasDb) return;
    // English A-Z: Alpha, Beta. French A-Z: the reverse.
    const fixtures = [
      { en: "Alpha Widget", fr: "Zulu Machin", frSort: "Zulu Machin" },
      { en: "Beta Widget", fr: "Le Alpha Machin", frSort: "Alpha Machin" },
    ];
    for (const [i, f] of fixtures.entries()) {
      const media = await addMovie(TMDB_BASE + i, f.en);
      ids.push(media.id);
      const row = { media_id: media.id, updated_at: new Date() };
      await db
        .insertInto("library_media_titles")
        .values([
          { ...row, language: "en", title: f.en, sort_title: f.en },
          { ...row, language: "fr", title: f.fr, sort_title: f.frSort },
        ])
        .execute();
    }
  });

  afterAll(async () => {
    if (!hasDb) return;
    if (ids.length > 0) {
      await db.deleteFrom("library_media").where("id", "in", ids).execute();
    }
    await db.destroy();
  });

  it("orders by the French sort title, reversing the English order", async () => {
    if (!hasDb) return;
    const fr = await run("fr", "Widget");
    const en = await run("en", "Widget");
    expect(fr).toEqual([...en].reverse());
  });

  it("sorts a manually overridden title by the title the user sees", async () => {
    if (!hasDb) return;
    await override({ title: "Aardvark" });
    try {
      const found = await run("fr", "Widget");
      expect(found.slice(0, 2)).toEqual([ids[0], ids[1]]);
    } finally {
      await override({});
    }
  });

  it("finds a media by its French substring", async () => {
    if (!hasDb) return;
    const found = await run("fr", "Zulu Machin");
    expect(found).toEqual([ids[0] as number]);
  });

  it("counts matches using the same French title filter as the list", async () => {
    if (!hasDb) return;
    const { movie_count } = await list("fr", "Zulu Machin");
    expect(movie_count).toBe(1);
  });

  it("still finds it by its English substring from a French list", async () => {
    if (!hasDb) return;
    const found = await run("fr", "Alpha Widget");
    expect(found).toEqual([ids[0] as number]);
  });

  it("falls back to the English sort column when no row exists", async () => {
    if (!hasDb) return;
    const orphan = await addMovie(TMDB_BASE + 99, "Orphan Widget");
    ids.push(orphan.id);
    const found = await run("fr", "Orphan Widget");
    expect(found).toEqual([orphan.id]);
  });
});
