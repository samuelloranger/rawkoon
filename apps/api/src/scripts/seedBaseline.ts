/**
 * Seed a representative library for performance-baseline measurement.
 *
 * This inserts synthetic movies, shows (with episodes), books (with editions and
 * files) and their media_files so the p50/p95 report driver has realistic row
 * counts to measure against BEFORE any optimization work. It touches ONLY a
 * reserved namespace — movies/shows use tmdb_id >= 990_000_000, books use a
 * "seed-" google_volume_id prefix, authors use a "Seed Author" name prefix — so
 * it never collides with or clobbers real library data.
 *
 * Idempotent: parents are upserted by their unique key; children (episodes,
 * media_files, book_files, book_author links) are deleted by parent and
 * recreated, so re-running with the same size converges to the same rows.
 *
 * Usage (from monorepo root):
 *   cd apps/api && bun --env-file=../../.env src/scripts/seedBaseline.ts small
 *   cd apps/api && bun --env-file=../../.env src/scripts/seedBaseline.ts medium
 *   cd apps/api && bun --env-file=../../.env src/scripts/seedBaseline.ts large
 *   cd apps/api && bun --env-file=../../.env src/scripts/seedBaseline.ts --clean
 */

import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";

/** Reserved id space so seed rows never touch real ones. */
const TMDB_BASE = 990_000_000;
const BOOK_VOLUME_PREFIX = "seed-vol-";
const AUTHOR_NAME_PREFIX = "Seed Author ";

type SizeName = "small" | "medium" | "large";

interface SizeSpec {
  movies: number;
  shows: number;
  episodesPerShow: number;
  books: number;
}

const SIZES: Record<SizeName, SizeSpec> = {
  small: { movies: 25, shows: 5, episodesPerShow: 10, books: 20 },
  medium: { movies: 500, shows: 40, episodesPerShow: 20, books: 150 },
  large: { movies: 3000, shows: 150, episodesPerShow: 30, books: 600 },
};

/** Run `fn` over `items` with bounded concurrency to keep the DB busy but sane. */
async function inBatches<T>(
  items: T[],
  size: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < items.length; i += size) {
    const slice = items.slice(i, i + size);
    await Promise.all(slice.map((item, j) => fn(item, i + j)));
  }
}

const CONCURRENCY = 25;
const RESOLUTIONS = [720, 1080, 2160];
const SOURCES = ["web", "bluray", "webrip"];

async function seedMovies(count: number): Promise<void> {
  const indices = Array.from({ length: count }, (_, i) => i);
  await inBatches(indices, CONCURRENCY, async (i) => {
    const tmdbId = TMDB_BASE + i;
    const title = `Seed Movie ${i}`;
    const year = 1980 + (i % 45);
    const media = await db
      .insertInto("library_media")
      .values({
        tmdb_id: tmdbId,
        type: "movie",
        title,
        year,
        status: "downloaded",
        monitored: true,
        list_title: title,
        list_year: year,
        updated_at: new Date(),
      })
      .onConflict((oc) =>
        oc.columns(["tmdb_id", "type"]).doUpdateSet({
          title,
          year,
          list_title: title,
          list_year: year,
          updated_at: new Date(),
        }),
      )
      .returning("id")
      .executeTakeFirstOrThrow();

    await db
      .deleteFrom("media_files")
      .where("media_id", "=", media.id)
      .execute();
    await db
      .insertInto("media_files")
      .values({
        media_id: media.id,
        file_path: `/library/movies/${title} (${year})/${title} (${year}).mkv`,
        file_name: `${title} (${year}).mkv`,
        size_bytes: BigInt(2_000_000_000 + i * 1000),
        duration_secs: 5400 + (i % 60) * 60,
        resolution: RESOLUTIONS[i % RESOLUTIONS.length],
        source: SOURCES[i % SOURCES.length],
        video_codec: "h264",
        language_tags: ["en"],
      })
      .execute();
  });
}

async function seedShows(
  count: number,
  episodesPerShow: number,
): Promise<void> {
  const indices = Array.from({ length: count }, (_, i) => i);
  await inBatches(
    indices,
    Math.max(1, Math.floor(CONCURRENCY / 4)),
    async (i) => {
      const tmdbId = TMDB_BASE + 500_000 + i;
      const title = `Seed Show ${i}`;
      const year = 1990 + (i % 35);
      const media = await db
        .insertInto("library_media")
        .values({
          tmdb_id: tmdbId,
          type: "show",
          title,
          year,
          status: "downloaded",
          tmdb_status: "Returning Series",
          monitored: true,
          list_title: title,
          list_year: year,
          updated_at: new Date(),
        })
        .onConflict((oc) =>
          oc.columns(["tmdb_id", "type"]).doUpdateSet({
            title,
            year,
            list_title: title,
            list_year: year,
            updated_at: new Date(),
          }),
        )
        .returning("id")
        .executeTakeFirstOrThrow();

      // Clear children, then recreate deterministically.
      await db
        .deleteFrom("library_episodes")
        .where("media_id", "=", media.id)
        .execute();
      await db
        .deleteFrom("media_files")
        .where("media_id", "=", media.id)
        .execute();

      for (let e = 0; e < episodesPerShow; e++) {
        const season = Math.floor(e / 10) + 1;
        const episode = (e % 10) + 1;
        const downloaded = e % 3 !== 0; // ~2/3 have a file
        const ep = await db
          .insertInto("library_episodes")
          .values({
            media_id: media.id,
            season,
            episode,
            title: `Episode ${episode}`,
            status: downloaded ? "downloaded" : "wanted",
            monitored: true,
            downloaded_at: downloaded ? new Date() : null,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        if (downloaded) {
          const name = `${title} - S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}.mkv`;
          await db
            .insertInto("media_files")
            .values({
              media_id: media.id,
              episode_id: ep.id,
              file_path: `/library/shows/${title}/Season ${season}/${name}`,
              file_name: name,
              size_bytes: BigInt(1_200_000_000 + e * 1000),
              duration_secs: 2600,
              resolution: RESOLUTIONS[e % RESOLUTIONS.length],
              source: SOURCES[e % SOURCES.length],
              video_codec: "h265",
              language_tags: ["en"],
            })
            .execute();
        }
      }
    },
  );
}

async function seedBooks(count: number): Promise<void> {
  const indices = Array.from({ length: count }, (_, i) => i);
  await inBatches(
    indices,
    Math.max(1, Math.floor(CONCURRENCY / 4)),
    async (i) => {
      const authorName = `${AUTHOR_NAME_PREFIX}${i % Math.max(1, Math.floor(count / 4))}`;
      const author = await db
        .insertInto("authors")
        .values({
          google_author_name: authorName,
          sort_name: authorName,
          updated_at: new Date(),
        })
        .onConflict((oc) =>
          oc.column("google_author_name").doUpdateSet({
            google_author_name: sql.ref("excluded.google_author_name"),
            // Prisma's empty upsert update was a no-op, so keep the stored timestamp.
            updated_at: sql`"authors"."updated_at"`,
          }),
        )
        .returning("id")
        .executeTakeFirstOrThrow();

      const volumeId = `${BOOK_VOLUME_PREFIX}${i}`;
      const title = `Seed Book ${i}`;
      const year = 1970 + (i % 55);
      const book = await db
        .insertInto("library_books")
        .values({
          google_volume_id: volumeId,
          title,
          language: i % 5 === 0 ? "fr" : "en",
          published_year: year,
          list_title: title,
          list_year: year,
          authors: [authorName],
          updated_at: new Date(),
        })
        .onConflict((oc) =>
          oc.column("google_volume_id").doUpdateSet({
            title,
            published_year: year,
            list_title: title,
            list_year: year,
            authors: [authorName],
            updated_at: new Date(),
          }),
        )
        .returning("id")
        .executeTakeFirstOrThrow();

      await db
        .deleteFrom("book_authors")
        .where("book_id", "=", book.id)
        .execute();
      await db
        .insertInto("book_authors")
        .values({ book_id: book.id, author_id: author.id, role: "author" })
        .execute();

      // One ebook + one audiobook edition, each with a file.
      const editions: Array<{ kind: string; format: string; ext: string }> = [
        { kind: "ebook", format: "epub", ext: "epub" },
        { kind: "audiobook", format: "m4b", ext: "m4b" },
      ];
      for (const spec of editions) {
        const edition = await db
          .insertInto("book_editions")
          .values({
            book_id: book.id,
            kind: spec.kind,
            status: "downloaded",
            updated_at: new Date(),
          })
          .onConflict((oc) =>
            oc.columns(["book_id", "kind"]).doUpdateSet({
              status: "downloaded",
              updated_at: new Date(),
            }),
          )
          .returning("id")
          .executeTakeFirstOrThrow();
        await db
          .deleteFrom("book_files")
          .where("edition_id", "=", edition.id)
          .execute();
        await db
          .insertInto("book_files")
          .values({
            edition_id: edition.id,
            file_path: `/library/books/${authorName}/${title} (${year})/${title}.${spec.ext}`,
            file_name: `${title}.${spec.ext}`,
            size_bytes: BigInt(
              spec.kind === "audiobook" ? 400_000_000 : 3_000_000,
            ),
            format: spec.format,
            duration_secs: spec.kind === "audiobook" ? 32000 : null,
            language_tags: [i % 5 === 0 ? "fr" : "en"],
          })
          .execute();
      }
    },
  );
}

/** Remove every seed-namespaced row (cascades handle children). */
async function clean(): Promise<void> {
  const media = await db
    .deleteFrom("library_media")
    .where("tmdb_id", ">=", TMDB_BASE)
    .executeTakeFirstOrThrow();
  const books = await db
    .deleteFrom("library_books")
    .where("google_volume_id", "like", `${BOOK_VOLUME_PREFIX}%`)
    .executeTakeFirstOrThrow();
  const authors = await db
    .deleteFrom("authors")
    .where("google_author_name", "like", `${AUTHOR_NAME_PREFIX}%`)
    .executeTakeFirstOrThrow();
  console.log(
    `Removed ${media.numDeletedRows} library_media, ${books.numDeletedRows} library_books, ${authors.numDeletedRows} authors (seed namespace).`,
  );
}

async function main(): Promise<void> {
  const arg = (process.argv[2] ?? "small").toLowerCase();

  if (arg === "--clean" || arg === "clean") {
    await clean();
    return;
  }

  if (!(arg in SIZES)) {
    console.error(
      `Unknown size "${arg}". Use one of: small | medium | large | --clean`,
    );
    process.exit(1);
  }

  const spec = SIZES[arg as SizeName];
  const startedAt = Date.now();
  console.log(
    `Seeding "${arg}" library: ${spec.movies} movies, ${spec.shows} shows x ${spec.episodesPerShow} eps, ${spec.books} books...`,
  );

  console.log("  - movies");
  await seedMovies(spec.movies);
  console.log("  - shows + episodes");
  await seedShows(spec.shows, spec.episodesPerShow);
  console.log("  - books + editions");
  await seedBooks(spec.books);

  const countRows = (
    table:
      | "library_media"
      | "library_episodes"
      | "media_files"
      | "library_books",
    type?: string,
  ) => {
    let query = db.selectFrom(table).select((eb) => eb.fn.countAll().as("n"));
    if (type) query = query.where("type", "=", type);
    return query.executeTakeFirstOrThrow().then((row) => Number(row.n));
  };
  const [movieCount, showCount, epCount, fileCount, bookCount] =
    await Promise.all([
      countRows("library_media", "movie"),
      countRows("library_media", "show"),
      countRows("library_episodes"),
      countRows("media_files"),
      countRows("library_books"),
    ]);

  console.log(`\nDone in ${Date.now() - startedAt}ms. Totals now:`);
  console.table({
    movies: movieCount,
    shows: showCount,
    episodes: epCount,
    media_files: fileCount,
    books: bookCount,
  });
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await db.destroy();
  });
