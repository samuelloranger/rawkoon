/**
 * The localized order and search are database expressions, so only a real
 * Postgres proves the fallback order and the two-title ILIKE. Skips without a
 * DATABASE_URL, matching the other integration-mode suites here.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "../src/db/client";
import {
  type LibraryListParams,
  queryLibraryList,
} from "../src/services/library/libraryListQueries";

const hasDb = !!process.env.DATABASE_URL;
const Media = db.orm.public.LibraryMedia;

const TMDB_BASE = 991_000_000;
const ids: number[] = [];

const list = (params: Partial<LibraryListParams>) =>
  queryLibraryList({
    titleLanguage: "fr",
    page: 1,
    limit: 100,
    sort_by: "title",
    sort_dir: "asc",
    ...params,
  });

async function run(params: Partial<LibraryListParams>): Promise<number[]> {
  const { rows } = await list(params);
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
      const media = await Media.create({
        tmdbId: TMDB_BASE + i,
        type: "movie",
        title: f.en,
        listTitle: f.en,
      });
      ids.push(media.id);
      await db.orm.public.LibraryMediaTitle.createAndCount([
        {
          mediaId: media.id,
          language: "en",
          title: f.en,
          sortTitle: f.en,
        },
        {
          mediaId: media.id,
          language: "fr",
          title: f.fr,
          sortTitle: f.frSort,
        },
      ]);
    }
  });

  afterAll(async () => {
    if (!hasDb) return;
    if (ids.length > 0) {
      await Media.where((m) => m.id.in(ids)).deleteAndCount();
    }
    await db.close();
  });

  it("orders by the French sort title, reversing the English order", async () => {
    if (!hasDb) return;
    const fr = await run({ titleLanguage: "fr", q: "Widget" });
    const en = await run({ titleLanguage: "en", q: "Widget" });
    expect(fr).toEqual([...en].reverse());
  });

  it("sorts a manually overridden title by the title the user sees", async () => {
    if (!hasDb) return;
    await Media.whereUnique({ id: ids[0] as number }).updateFirst({
      overrides: { title: "Aardvark" },
    });
    try {
      const found = await run({ titleLanguage: "fr", q: "Widget" });
      expect(found.slice(0, 2)).toEqual([ids[0], ids[1]]);
    } finally {
      await Media.whereUnique({ id: ids[0] as number }).updateFirst({
        overrides: {},
      });
    }
  });

  it("finds a media by its French substring", async () => {
    if (!hasDb) return;
    const found = await run({ titleLanguage: "fr", q: "Zulu Machin" });
    expect(found).toEqual([ids[0] as number]);
  });

  it("counts matches using the same French title filter as the list", async () => {
    if (!hasDb) return;
    const { movie_count } = await list({ q: "Zulu Machin" });
    expect(movie_count).toBe(1);
  });

  it("still finds it by its English substring from a French list", async () => {
    if (!hasDb) return;
    const found = await run({ titleLanguage: "fr", q: "Alpha Widget" });
    expect(found).toEqual([ids[0] as number]);
  });

  it("falls back to the English sort column when no row exists", async () => {
    if (!hasDb) return;
    const orphan = await Media.create({
      tmdbId: TMDB_BASE + 99,
      type: "movie",
      title: "Orphan Widget",
      listTitle: "Orphan Widget",
    });
    ids.push(orphan.id);
    const found = await run({ titleLanguage: "fr", q: "Orphan Widget" });
    expect(found).toEqual([orphan.id]);
  });
});
