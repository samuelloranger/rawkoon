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
    .insertInto("library_media")
    .values({ tmdb_id: tmdbId, type: "show", title, updated_at: now() })
    .returning("id")
    .executeTakeFirstOrThrow();

async function cleanup() {
  if (!hasDb) return;
  await db
    .deleteFrom("download_history")
    .where("release_title", "like", `${ID_PREFIX}%`)
    .execute();
  if (ids.media.length > 0) {
    await db.deleteFrom("library_media").where("id", "in", ids.media).execute();
  }
  if (ids.books.length > 0) {
    await db.deleteFrom("library_books").where("id", "in", ids.books).execute();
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
      .deleteFrom("library_media")
      .where("tmdb_id", ">=", TMDB_BASE)
      .where("tmdb_id", "<", TMDB_BASE + 100)
      .execute();
    await db
      .deleteFrom("library_books")
      .where("google_volume_id", "like", `${ID_PREFIX}%`)
      .execute();
    await db
      .deleteFrom("authors")
      .where("google_author_name", "like", `${ID_PREFIX}%`)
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
            .insertInto("library_episodes")
            .values({
              media_id: media.id,
              season: (i % 2) + 1,
              episode: Math.floor(i / 2) + 1,
              status: i < 3 ? "downloaded" : "wanted",
            })
            .execute(),
        ),
      );
    }

    const rows = await db
      .selectFrom("library_media")
      .select(["episode_count", "downloaded_episode_count", "season_count"])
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
          .insertInto("media_files")
          .values({
            media_id: media.id,
            file_path: `/tmp/${ID_PREFIX}${media.id}-${i}.mkv`,
            file_name: `file-${i}.mkv`,
            size_bytes: BigInt(size),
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
          .insertInto("download_history")
          .values({
            media_id: media.id,
            release_title: `${ID_PREFIX}${media.id}-${i}`,
            grabbed_at: grabbedAt,
            completed_at: new Date(Date.UTC(2026, 0, 2, 0, 0, i)),
          })
          .execute(),
      ),
    );

    const row = await db
      .selectFrom("library_media")
      .select(["total_size_bytes", "last_grabbed_at"])
      .where("id", "=", media.id)
      .executeTakeFirstOrThrow();
    expect(Number(row.total_size_bytes)).toBe(55_000);
    expect(row.last_grabbed_at?.toISOString()).toBe(
      grabs[grabs.length - 1]?.toISOString(),
    );
  });

  it("keeps book edition totals, last_grabbed_at and author cache exact across parallel writes", async () => {
    const book = await db
      .insertInto("library_books")
      .values({
        google_volume_id: `${ID_PREFIX}book-1`,
        title: "Rollup Race Book",
        updated_at: now(),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.books.push(book.id);
    const edition = await db
      .insertInto("book_editions")
      .values({ book_id: book.id, kind: "audiobook", updated_at: now() })
      .returning("id")
      .executeTakeFirstOrThrow();

    const authors = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        db
          .insertInto("authors")
          .values({
            google_author_name: `${ID_PREFIX}author-${i}`,
            updated_at: now(),
          })
          .returning(["id", "google_author_name"])
          .executeTakeFirstOrThrow(),
      ),
    );
    ids.authors.push(...authors.map((a) => a.id));
    await Promise.all(
      authors.map((author) =>
        db
          .insertInto("book_authors")
          .values({ author_id: author.id, book_id: book.id, role: "author" })
          .execute(),
      ),
    );

    await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        db
          .insertInto("book_files")
          .values({
            edition_id: edition.id,
            file_path: `/tmp/${ID_PREFIX}${edition.id}-${i}.m4b`,
            file_name: `part-${i}.m4b`,
            size_bytes: BigInt((i + 1) * 1000),
            format: "m4b",
            duration_secs: (i + 1) * 10,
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
          .insertInto("download_history")
          .values({
            book_edition_id: edition.id,
            release_title: `${ID_PREFIX}book-${edition.id}-${i}`,
            grabbed_at: grabbedAt,
            completed_at: new Date(Date.UTC(2026, 0, 2, 0, 0, i)),
          })
          .execute(),
      ),
    );

    const [editionRow, bookRow] = await Promise.all([
      db
        .selectFrom("book_editions")
        .select(["total_size_bytes", "duration_secs", "last_grabbed_at"])
        .where("id", "=", edition.id)
        .executeTakeFirstOrThrow(),
      db
        .selectFrom("library_books")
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
