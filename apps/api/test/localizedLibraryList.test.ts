/**
 * Only a real Postgres proves the join, the COALESCE ordering and the
 * two-column search. Skips without a DATABASE_URL, matching the other
 * integration-mode suites here.
 */
import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { createKysely } from "../src/db/createKysely";

const hasDb = !!process.env.DATABASE_URL;

// test/preload.ts mocks ../src/db with a null-returning proxy for every suite,
// so a real connection has to be built here rather than imported.
const prisma = hasDb
  ? new PrismaClient({
      adapter: new PrismaPg({
        connectionString: process.env.DATABASE_URL as string,
      }),
    })
  : (null as unknown as PrismaClient);

const db = createKysely(process.env.DATABASE_URL);
mock.module("@rawkoon/api/db/kysely", () => ({ db }));
const { queryLibraryList } = await import(
  "../src/services/library/libraryListQueries"
);

const TMDB_BASE = 991_000_000;
const ids: number[] = [];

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
      const media = await prisma.libraryMedia.create({
        data: {
          tmdbId: TMDB_BASE + i,
          type: "movie",
          title: f.en,
          listTitle: f.en,
        },
      });
      ids.push(media.id);
      await prisma.libraryMediaTitle.createMany({
        data: [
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
        ],
      });
    }
  });

  afterAll(async () => {
    if (!hasDb) return;
    if (ids.length > 0) {
      await prisma.libraryMedia.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.$disconnect();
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
    await prisma.libraryMedia.update({
      where: { id: ids[0] as number },
      data: { overrides: { title: "Aardvark" } },
    });
    try {
      const found = await run("fr", "Widget");
      expect(found.slice(0, 2)).toEqual([ids[0], ids[1]]);
    } finally {
      await prisma.libraryMedia.update({
        where: { id: ids[0] as number },
        data: { overrides: {} },
      });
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
    const orphan = await prisma.libraryMedia.create({
      data: {
        tmdbId: TMDB_BASE + 99,
        type: "movie",
        title: "Orphan Widget",
        listTitle: "Orphan Widget",
      },
    });
    ids.push(orphan.id);
    const found = await run("fr", "Orphan Widget");
    expect(found).toEqual([orphan.id]);
  });
});
