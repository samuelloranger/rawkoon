/**
 * Rollup columns are maintained by PL/pgSQL triggers, so only a real Postgres
 * proves concurrent writes leave exact summary values. Skips without a
 * DATABASE_URL, matching the other integration-mode suites here.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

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

const TMDB_BASE = 993_000_000;
const ID_PREFIX = "rollup-race-test-";
const ids: { media: number[]; books: number[]; authors: number[] } = {
  media: [],
  books: [],
  authors: [],
};

async function cleanup() {
  if (!hasDb) return;
  await prisma.downloadHistory.deleteMany({
    where: { releaseTitle: { startsWith: ID_PREFIX } },
  });
  if (ids.media.length > 0) {
    await prisma.libraryMedia.deleteMany({ where: { id: { in: ids.media } } });
  }
  if (ids.books.length > 0) {
    await prisma.libraryBook.deleteMany({ where: { id: { in: ids.books } } });
  }
  if (ids.authors.length > 0) {
    await prisma.author.deleteMany({ where: { id: { in: ids.authors } } });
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
    await prisma.libraryMedia.deleteMany({
      where: { tmdbId: { gte: TMDB_BASE, lt: TMDB_BASE + 100 } },
    });
    await prisma.libraryBook.deleteMany({
      where: { googleVolumeId: { startsWith: ID_PREFIX } },
    });
    await prisma.author.deleteMany({
      where: { googleAuthorName: { startsWith: ID_PREFIX } },
    });
  });

  afterAll(async () => {
    if (!hasDb) return;
    await cleanup();
    await prisma.$disconnect();
  });

  it("keeps episode, downloaded and season counts exact across parallel inserts", async () => {
    if (!hasDb) return;
    for (let show = 0; show < 10; show++) {
      const media = await prisma.libraryMedia.create({
        data: {
          tmdbId: TMDB_BASE + show,
          type: "show",
          title: `Rollup Race Show ${show}`,
        },
      });
      ids.media.push(media.id);
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          prisma.libraryEpisode.create({
            data: {
              mediaId: media.id,
              season: (i % 2) + 1,
              episode: Math.floor(i / 2) + 1,
              status: i < 3 ? "downloaded" : "wanted",
            },
          }),
        ),
      );
    }

    const rows = await prisma.libraryMedia.findMany({
      where: { id: { in: ids.media } },
      select: {
        episodeCount: true,
        downloadedEpisodeCount: true,
        seasonCount: true,
      },
    });
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      expect(row.episodeCount).toBe(10);
      expect(row.downloadedEpisodeCount).toBe(3);
      expect(row.seasonCount).toBe(2);
    }
  });

  it("keeps total_size_bytes and last_grabbed_at exact across parallel writes", async () => {
    if (!hasDb) return;
    const media = await prisma.libraryMedia.create({
      data: {
        tmdbId: TMDB_BASE + 10,
        type: "show",
        title: "Rollup Race Files",
      },
    });
    ids.media.push(media.id);

    const sizes = Array.from({ length: 10 }, (_, i) => (i + 1) * 1000);
    await Promise.all(
      sizes.map((size, i) =>
        prisma.mediaFile.create({
          data: {
            mediaId: media.id,
            filePath: `/tmp/${ID_PREFIX}${media.id}-${i}.mkv`,
            fileName: `file-${i}.mkv`,
            sizeBytes: BigInt(size),
          },
        }),
      ),
    );

    const grabs = Array.from(
      { length: 10 },
      (_, i) => new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
    );
    await Promise.all(
      grabs.map((grabbedAt, i) =>
        prisma.downloadHistory.create({
          data: {
            mediaId: media.id,
            releaseTitle: `${ID_PREFIX}${media.id}-${i}`,
            grabbedAt,
            completedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, i)),
          },
        }),
      ),
    );

    const row = await prisma.libraryMedia.findUniqueOrThrow({
      where: { id: media.id },
      select: { totalSizeBytes: true, lastGrabbedAt: true },
    });
    expect(Number(row.totalSizeBytes)).toBe(55_000);
    expect(row.lastGrabbedAt?.toISOString()).toBe(
      grabs[grabs.length - 1]?.toISOString(),
    );
  });

  it("keeps book edition totals, last_grabbed_at and author cache exact across parallel writes", async () => {
    if (!hasDb) return;
    const book = await prisma.libraryBook.create({
      data: {
        googleVolumeId: `${ID_PREFIX}book-1`,
        title: "Rollup Race Book",
      },
    });
    ids.books.push(book.id);
    const edition = await prisma.bookEdition.create({
      data: { bookId: book.id, kind: "audiobook" },
    });

    const authors = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        prisma.author.create({
          data: { googleAuthorName: `${ID_PREFIX}author-${i}` },
        }),
      ),
    );
    ids.authors.push(...authors.map((a) => a.id));
    await Promise.all(
      authors.map((author) =>
        prisma.bookAuthor.create({
          data: { authorId: author.id, bookId: book.id, role: "author" },
        }),
      ),
    );

    await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        prisma.bookFile.create({
          data: {
            editionId: edition.id,
            filePath: `/tmp/${ID_PREFIX}${edition.id}-${i}.m4b`,
            fileName: `part-${i}.m4b`,
            sizeBytes: BigInt((i + 1) * 1000),
            format: "m4b",
            durationSecs: (i + 1) * 10,
          },
        }),
      ),
    );

    const grabs = Array.from(
      { length: 5 },
      (_, i) => new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
    );
    await Promise.all(
      grabs.map((grabbedAt, i) =>
        prisma.downloadHistory.create({
          data: {
            bookEditionId: edition.id,
            releaseTitle: `${ID_PREFIX}book-${edition.id}-${i}`,
            grabbedAt,
            completedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, i)),
          },
        }),
      ),
    );

    const [editionRow, bookRow] = await Promise.all([
      prisma.bookEdition.findUniqueOrThrow({
        where: { id: edition.id },
        select: {
          totalSizeBytes: true,
          durationSecs: true,
          lastGrabbedAt: true,
        },
      }),
      prisma.libraryBook.findUniqueOrThrow({
        where: { id: book.id },
        select: { authors: true },
      }),
    ]);
    expect(Number(editionRow.totalSizeBytes)).toBe(15_000);
    expect(editionRow.durationSecs).toBe(150);
    expect(editionRow.lastGrabbedAt?.toISOString()).toBe(
      grabs[grabs.length - 1]?.toISOString(),
    );
    expect(bookRow.authors).toEqual(
      authors.map((a) => a.googleAuthorName).sort(),
    );
  });
});
