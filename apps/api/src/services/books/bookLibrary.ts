import type { Transaction } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";
import {
  getBookMetadataProvider,
  BookProviderUnavailableError,
} from "@rawkoon/api/services/books";
import { pinQueriedIsbn } from "@rawkoon/api/services/books/googleBooksProvider";
import { refreshBookMetadata } from "@rawkoon/api/services/books/refreshBookMetadata";
import { serializePerBook } from "@rawkoon/api/services/books/refreshQueue";
import type { BookEditionKind } from "@rawkoon/shared/types";

/**
 * Add a provider volume to the library.
 *
 * Extracted from the POST /api/books handler so the author-release worker adds
 * books the same way a person does — one upsert path, one set of edition
 * defaults, one author-link convention. A second implementation would drift.
 */

type Trx = Transaction<DB>;

/** Find or create an author by name; a second add of the same name reuses its row. */
const upsertAuthor = async (trx: Trx, name: string) => {
  const existing = await trx
    .selectFrom("authors")
    .select("id")
    .where("google_author_name", "=", name)
    .executeTakeFirst();
  if (existing) return existing.id;
  const inserted = await trx
    .insertInto("authors")
    .values({
      google_author_name: name,
      sort_name: name,
      updated_at: new Date(),
    })
    .onConflict((oc) => oc.column("google_author_name").doNothing())
    .returning("id")
    .executeTakeFirst();
  if (inserted) return inserted.id;
  const raced = await trx
    .selectFrom("authors")
    .select("id")
    .where("google_author_name", "=", name)
    .executeTakeFirstOrThrow();
  return raced.id;
};

const upsertEdition = async (
  trx: Trx,
  values: {
    bookId: number;
    kind: BookEditionKind;
    monitored: boolean;
    bookQualityProfileId: number | null;
  },
) => {
  const existing = await trx
    .selectFrom("book_editions")
    .select("id")
    .where("book_id", "=", values.bookId)
    .where("kind", "=", values.kind)
    .executeTakeFirst();
  if (existing) return;
  await trx
    .insertInto("book_editions")
    .values({
      book_id: values.bookId,
      kind: values.kind,
      monitored: values.monitored,
      book_quality_profile_id: values.bookQualityProfileId,
      updated_at: new Date(),
    })
    .onConflict((oc) => oc.columns(["book_id", "kind"]).doNothing())
    .execute();
};

const linkBookAuthor = async (trx: Trx, authorId: number, bookId: number) => {
  const existing = await trx
    .selectFrom("book_authors")
    .select("id")
    .where("author_id", "=", authorId)
    .where("book_id", "=", bookId)
    .where("role", "=", "author")
    .executeTakeFirst();
  if (existing) return;
  await trx
    .insertInto("book_authors")
    .values({ author_id: authorId, book_id: bookId, role: "author" })
    .onConflict((oc) =>
      oc.columns(["author_id", "book_id", "role"]).doNothing(),
    )
    .execute();
};

export type AddBookOutcome =
  | { added: true; bookId: number; created: boolean }
  | { added: false; reason: string; unavailable?: boolean };

/**
 * Resolve the profile for an edition kind.
 *
 * Kind-scoped so an ebook edition never inherits an audiobook profile. An
 * explicit id always wins; otherwise the exact-kind profile, then a `both`
 * profile, then the configured default.
 */
export async function resolveBookProfileId(
  kind: BookEditionKind,
  explicit?: number | null,
): Promise<number | null> {
  if (explicit) return explicit;
  const [profiles, settings] = await Promise.all([
    db.selectFrom("book_quality_profiles").select(["id", "kind"]).execute(),
    db
      .selectFrom("media_settings")
      .select("default_book_quality_profile_id as defaultBookQualityProfileId")
      .where("id", "=", 1)
      .executeTakeFirst(),
  ]);
  const exact = profiles.find((p) => p.kind === kind);
  if (exact) return exact.id;
  const both = profiles.find((p) => p.kind === "both");
  return both?.id ?? settings?.defaultBookQualityProfileId ?? null;
}

export async function addBookFromVolume(opts: {
  volumeId: string;
  kinds: BookEditionKind[];
  bookQualityProfileId?: number | null;
  monitored?: boolean;
  /** Prefer this ISBN over the provider volume's primary identifier. */
  isbn13?: string | null;
}): Promise<AddBookOutcome> {
  const volumeId = opts.volumeId.trim();
  if (!volumeId) return { added: false, reason: "volumeId is required" };

  const kinds = opts.kinds.length > 0 ? opts.kinds : (["ebook"] as const);

  const provider = await getBookMetadataProvider();
  if (!provider) {
    return {
      added: false,
      reason: "Google Books is not configured. Add an API key in Integrations.",
    };
  }

  let meta;
  try {
    meta = await provider.getBook(volumeId);
  } catch (e) {
    // A provider outage is not "this book does not exist" — the caller has to
    // be able to retry later rather than record a permanent absence.
    if (e instanceof BookProviderUnavailableError) {
      return {
        added: false,
        reason: `Google Books is unavailable: ${e.message}`,
        unavailable: true,
      };
    }
    throw e;
  }
  if (!meta) return { added: false, reason: "Volume not found" };

  // An ISBN search pins the operator's identifier on the search hit. getBook
  // reloads the volume and can replace it with a sibling edition's ISBN_13;
  // keep the typed one when the caller still has it.
  if (opts.isbn13) {
    meta = pinQueriedIsbn(meta, opts.isbn13);
  }

  const profileByKind = new Map<BookEditionKind, number | null>();
  for (const kind of kinds) {
    profileByKind.set(
      kind,
      await resolveBookProfileId(kind, opts.bookQualityProfileId),
    );
  }

  const existing = await db
    .selectFrom("library_books")
    .select("id")
    .where("google_volume_id", "=", volumeId)
    .executeTakeFirst();

  const bookId = await db.transaction().execute(async (trx) => {
    const created = await trx
      .insertInto("library_books")
      .values({
        google_volume_id: volumeId,
        isbn13: meta.isbn13,
        title: meta.title,
        sort_title: meta.title,
        subtitle: meta.subtitle,
        overview: meta.overview,
        cover_url: meta.coverUrl,
        language: meta.language,
        published_year: meta.publishedYear,
        series_name: meta.seriesName,
        series_position: meta.seriesPosition,
        updated_at: new Date(),
      })
      .onConflict((oc) =>
        oc.column("google_volume_id").doUpdateSet({
          // Refresh metadata but never clobber the title, which is the indexer
          // search term and may have been overridden.
          //
          // isbn13 only when this add carried one: re-adding a volume without an
          // ISBN must not replace the operator's identifier with the volume
          // record's primary one, which is regularly a sibling printing's. An
          // empty column is filled by the enrich below.
          ...(opts.isbn13 ? { isbn13: meta.isbn13 } : {}),
          overview: meta.overview,
          cover_url: meta.coverUrl,
          series_name: meta.seriesName,
          series_position: meta.seriesPosition,
          updated_at: new Date(),
        }),
      )
      .returning("id")
      .executeTakeFirstOrThrow();

    // Authors go through the join table; the trigger refreshes
    // LibraryBook.authors from role='author' rows.
    for (const name of meta.authors) {
      const authorId = await upsertAuthor(trx, name);
      await linkBookAuthor(trx, authorId, created.id);
    }

    // A book with no editions is invisible to every worker, so always create
    // at least one.
    for (const kind of kinds) {
      await upsertEdition(trx, {
        bookId: created.id,
        kind,
        monitored: opts.monitored ?? true,
        bookQualityProfileId: profileByKind.get(kind) ?? null,
      });
    }

    return created.id;
  });

  // Enrich on add so an unattended add — author monitoring — gets the same
  // metadata a hand-added book does. A failure here must not fail the add: the
  // book exists and can be refreshed later.
  try {
    // Queued like every other refresh: adding a volume that already exists
    // re-runs this, and an unqueued run racing an override save could finish
    // last and overwrite the columns with a stale snapshot.
    await serializePerBook(bookId, () => refreshBookMetadata(bookId));
  } catch (e) {
    console.warn(
      `[books] metadata enrichment failed for book ${bookId}: ${
        e instanceof Error ? e.message : String(e)
      }`,
    );
  }

  return { added: true, bookId, created: !existing };
}

/**
 * Add a book straight from scraped metadata, for discovery sources whose titles
 * Google Books does not index (francophone-Québec palmarès books). There is no
 * provider volume, so the row is keyed by a synthetic `googleVolumeId` derived
 * from the ISBN — the column is required and unique, and a real Google id would
 * only exist if Google had the book, which is exactly the case this handles.
 * De-duped by ISBN so it never creates a second row for a book already added
 * through a real Google volume.
 */
export async function addBookFromMetadata(opts: {
  isbn13: string;
  title: string;
  author?: string | null;
  overview?: string | null;
  coverUrl?: string | null;
  publishedYear?: number | null;
  language?: string | null;
  kinds: BookEditionKind[];
  bookQualityProfileId?: number | null;
  monitored?: boolean;
}): Promise<AddBookOutcome> {
  const isbn13 = opts.isbn13.trim();
  const title = opts.title.trim();
  if (!isbn13) return { added: false, reason: "isbn13 is required" };
  if (!title) return { added: false, reason: "title is required" };

  const kinds = opts.kinds.length > 0 ? opts.kinds : (["ebook"] as const);

  // If the book already exists (added earlier via a real Google volume or a
  // previous metadata add), reuse it rather than creating a duplicate row.
  const byIsbn = await db
    .selectFrom("library_books")
    .select("id")
    .where("isbn13", "=", isbn13)
    .limit(1)
    .executeTakeFirst();
  const syntheticId = `leslibraires:${isbn13}`;

  const profileByKind = new Map<BookEditionKind, number | null>();
  for (const kind of kinds) {
    profileByKind.set(
      kind,
      await resolveBookProfileId(kind, opts.bookQualityProfileId),
    );
  }

  const bookId = await db.transaction().execute(async (trx) => {
    const book = byIsbn
      ? await trx
          .selectFrom("library_books")
          .select("id")
          .where("id", "=", byIsbn.id)
          .executeTakeFirstOrThrow()
      : await trx
          .insertInto("library_books")
          .values({
            google_volume_id: syntheticId,
            isbn13,
            title,
            sort_title: title,
            overview: opts.overview ?? null,
            cover_url: opts.coverUrl ?? null,
            language: opts.language ?? undefined,
            published_year: opts.publishedYear ?? null,
            updated_at: new Date(),
          })
          .onConflict((oc) =>
            oc.column("google_volume_id").doUpdateSet({
              overview: opts.overview ?? null,
              cover_url: opts.coverUrl ?? null,
              updated_at: new Date(),
            }),
          )
          .returning("id")
          .executeTakeFirstOrThrow();

    const authorName = opts.author?.trim();
    if (authorName) {
      const authorId = await upsertAuthor(trx, authorName);
      await linkBookAuthor(trx, authorId, book.id);
    }

    for (const kind of kinds) {
      await upsertEdition(trx, {
        bookId: book.id,
        kind,
        monitored: opts.monitored ?? true,
        bookQualityProfileId: profileByKind.get(kind) ?? null,
      });
    }

    return book.id;
  });

  return { added: true, bookId, created: !byIsbn };
}
