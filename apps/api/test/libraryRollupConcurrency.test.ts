/**
 * Rollup columns are maintained by PL/pgSQL triggers, so only a real Postgres
 * proves concurrent writes leave exact summary values. Skips without a
 * DATABASE_URL, matching the other integration-mode suites here.
 */
import { afterAll, beforeAll, describe, expect, it as bunIt } from "bun:test";
import { createKysely } from "../src/db/createKysely";

const hasDb = !!process.env.DATABASE_URL;

// test/preload.ts fakes the shared client, so a real connection is built here.
const db = createKysely(process.env.DATABASE_URL);
const now = () => new Date();

const it = bunIt.skipIf(!hasDb);

const TMDB_BASE = 993_000_000;
const ID_PREFIX = "rollup-race-test-";
const ids: { media: number[]; books: number[]; authors: number[] } = {
  media: [],
  books: [],
  authors: [],
};

const addShow = (tmdbId: number, title: string) =>
  db
    .insertInto("libraryMedia")
    .values({ tmdbId, type: "show", title, updatedAt: now() })
    .returning("id")
    .executeTakeFirstOrThrow();

async function cleanup() {
  if (!hasDb) return;
  await db
    .deleteFrom("downloadHistory")
    .where("releaseTitle", "like", `${ID_PREFIX}%`)
    .execute();
  if (ids.media.length > 0) {
    await db.deleteFrom("libraryMedia").where("id", "in", ids.media).execute();
  }
  if (ids.books.length > 0) {
    await db.deleteFrom("libraryBooks").where("id", "in", ids.books).execute();
  }
  if (ids.authors.length > 0) {
    await db.deleteFrom("authors").where("id", "in", ids.authors).execute();
  }
  ids.media = [];
  ids.books = [];
  ids.authors = [];
}

describe("library rollup triggers under concurrent writes", () => {
  beforeAll(async () => {
    if (!hasDb) return;
    // Leftovers from a crashed run in this test's own fixture range.
    await cleanup();
    await db
      .deleteFrom("libraryMedia")
      .where("tmdbId", ">=", TMDB_BASE)
      .where("tmdbId", "<", TMDB_BASE + 100)
      .execute();
    await db
      .deleteFrom("libraryBooks")
      .where("googleVolumeId", "like", `${ID_PREFIX}%`)
      .execute();
    await db
      .deleteFrom("authors")
      .where("googleAuthorName", "like", `${ID_PREFIX}%`)
      .execute();
  });

  afterAll(async () => {
    if (!hasDb) return;
    await cleanup();
    await db.destroy();
  });

  it("keeps episode, downloaded and season counts exact across parallel inserts", async () => {
    for (let show = 0; show < 10; show++) {
      const media = await addShow(TMDB_BASE + show, `Rollup Race Show ${show}`);
      ids.media.push(media.id);
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          db
            .insertInto("libraryEpisodes")
            .values({
              mediaId: media.id,
              season: (i % 2) + 1,
              episode: Math.floor(i / 2) + 1,
              status: i < 3 ? "downloaded" : "wanted",
            })
            .execute(),
        ),
      );
    }

    const rows = await db
      .selectFrom("libraryMedia")
      .select(["episodeCount", "downloadedEpisodeCount", "seasonCount"])
      .where("id", "in", ids.media)
      .execute();
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      expect(row.episode_count).toBe(10);
      expect(row.downloaded_episode_count).toBe(3);
      expect(row.season_count).toBe(2);
    }
  });

  it("keeps total_size_bytes and last_grabbed_at exact across parallel writes", async () => {
    const media = await addShow(TMDB_BASE + 10, "Rollup Race Files");
    ids.media.push(media.id);

    const sizes = Array.from({ length: 10 }, (_, i) => (i + 1) * 1000);
    await Promise.all(
      sizes.map((size, i) =>
        db
          .insertInto("mediaFiles")
          .values({
            mediaId: media.id,
            filePath: `/tmp/${ID_PREFIX}${media.id}-${i}.mkv`,
            fileName: `file-${i}.mkv`,
            sizeBytes: BigInt(size),
          })
          .execute(),
      ),
    );

    const grabs = Array.from(
      { length: 10 },
      (_, i) => new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
    );
    await Promise.all(
      grabs.map((grabbedAt, i) =>
        db
          .insertInto("downloadHistory")
          .values({
            mediaId: media.id,
            releaseTitle: `${ID_PREFIX}${media.id}-${i}`,
            grabbedAt,
            completedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, i)),
          })
          .execute(),
      ),
    );

    const row = await db
      .selectFrom("libraryMedia")
      .select(["totalSizeBytes", "lastGrabbedAt"])
      .where("id", "=", media.id)
      .executeTakeFirstOrThrow();
    expect(Number(row.total_size_bytes)).toBe(55_000);
    expect(row.last_grabbed_at?.toISOString()).toBe(
      grabs[grabs.length - 1]?.toISOString(),
    );
  });

  it("keeps book edition totals, last_grabbed_at and author cache exact across parallel writes", async () => {
    const book = await db
      .insertInto("libraryBooks")
      .values({
        googleVolumeId: `${ID_PREFIX}book-1`,
        title: "Rollup Race Book",
        updatedAt: now(),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.books.push(book.id);
    const edition = await db
      .insertInto("bookEditions")
      .values({ bookId: book.id, kind: "audiobook", updatedAt: now() })
      .returning("id")
      .executeTakeFirstOrThrow();

    const authors = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        db
          .insertInto("authors")
          .values({
            googleAuthorName: `${ID_PREFIX}author-${i}`,
            updatedAt: now(),
          })
          .returning(["id", "googleAuthorName"])
          .executeTakeFirstOrThrow(),
      ),
    );
    ids.authors.push(...authors.map((a) => a.id));
    await Promise.all(
      authors.map((author) =>
        db
          .insertInto("bookAuthors")
          .values({ authorId: author.id, bookId: book.id, role: "author" })
          .execute(),
      ),
    );

    await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        db
          .insertInto("bookFiles")
          .values({
            editionId: edition.id,
            filePath: `/tmp/${ID_PREFIX}${edition.id}-${i}.m4b`,
            fileName: `part-${i}.m4b`,
            sizeBytes: BigInt((i + 1) * 1000),
            format: "m4b",
            durationSecs: (i + 1) * 10,
          })
          .execute(),
      ),
    );

    const grabs = Array.from(
      { length: 5 },
      (_, i) => new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
    );
    await Promise.all(
      grabs.map((grabbedAt, i) =>
        db
          .insertInto("downloadHistory")
          .values({
            bookEditionId: edition.id,
            releaseTitle: `${ID_PREFIX}book-${edition.id}-${i}`,
            grabbedAt,
            completedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, i)),
          })
          .execute(),
      ),
    );

    const [editionRow, bookRow] = await Promise.all([
      db
        .selectFrom("bookEditions")
        .select(["totalSizeBytes", "durationSecs", "lastGrabbedAt"])
        .where("id", "=", edition.id)
        .executeTakeFirstOrThrow(),
      db
        .selectFrom("libraryBooks")
        .select("authors")
        .where("id", "=", book.id)
        .executeTakeFirstOrThrow(),
    ]);
    expect(Number(editionRow.total_size_bytes)).toBe(15_000);
    expect(editionRow.duration_secs).toBe(150);
    expect(editionRow.last_grabbed_at?.toISOString()).toBe(
      grabs[grabs.length - 1]?.toISOString(),
    );
    expect(bookRow.authors).toEqual(
      authors.map((a) => a.google_author_name).sort(),
    );
  });
});
