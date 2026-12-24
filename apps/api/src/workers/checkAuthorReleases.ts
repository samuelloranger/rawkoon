import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { BookProviderUnavailableError } from "@rawkoon/api/services/books";
import { getBookMetadataProvider } from "@rawkoon/api/services/books";
import { addBookFromVolume } from "@rawkoon/api/services/books/bookLibrary";
import { notifyAdminsAuthorNewReleases } from "@rawkoon/api/workers/notifyBookEvents";
import type { BookEditionKind } from "@rawkoon/shared/types";

/**
 * Add new titles from monitored authors.
 *
 * Google Books exposes no author id, so an author IS a name string (see the
 * spec's risk list: homonymous authors collide). `inauthor:` is the only handle
 * available, and it is what the provider's getAuthorBooks uses.
 *
 * `monitorLanguages` is the guard against collecting every translation: a book
 * is one language (see LibraryBook.language), so "the French one" and "the
 * English one" are two different rows. Empty means any language.
 *
 * `monitorFrom` is the guard against a first run pulling an author's entire
 * backlist into the library: only volumes published in or after that year are
 * added. An author monitored with no monitorFrom is treated as "from now",
 * using the year the monitoring was switched on.
 */

const KINDS: BookEditionKind[] = ["ebook", "audiobook"];

function normalizeKinds(raw: string[]): BookEditionKind[] {
  const kinds = raw.filter((k): k is BookEditionKind =>
    KINDS.includes(k as BookEditionKind),
  );
  return kinds.length > 0 ? kinds : ["ebook"];
}

export async function checkAuthorReleases(): Promise<void> {
  const settings = await db
    .selectFrom("app_settings")
    .select("books_enabled")
    .where("id", "=", 1)
    .executeTakeFirst();
  if (settings?.books_enabled !== true) return;

  const provider = await getBookMetadataProvider();
  if (!provider) return;

  const authors = await db
    .selectFrom("authors")
    .select([
      "id",
      "google_author_name as googleAuthorName",
      "monitor_from as monitorFrom",
      "monitor_edition_kinds as monitorEditionKinds",
      "monitor_languages as monitorLanguages",
      "book_quality_profile_id as bookQualityProfileId",
      "updated_at as updatedAt",
    ])
    .where("monitored", "=", true)
    .execute();

  for (const author of authors) {
    try {
      let volumes;
      try {
        volumes = await provider.getAuthorBooks(author.googleAuthorName, {
          limit: 40,
          languages: author.monitorLanguages,
        });
      } catch (e) {
        // A provider outage must not advance lastCheckedAt: the next run has to
        // cover the same window, or new titles published during the outage are
        // never seen.
        if (e instanceof BookProviderUnavailableError) {
          console.warn(
            `[checkAuthorReleases] provider unavailable for "${author.googleAuthorName}": ${e.message}`,
          );
          continue;
        }
        throw e;
      }

      const fromYear = (
        author.monitorFrom ?? author.updatedAt
      ).getUTCFullYear();

      // langRestrict narrows the query, but the volume's own language is what
      // ends up on the row — and mapVolume rewrites it when the ISBN
      // registration group disagrees with Google. Filter on that final value,
      // or a French-only follow still lands the odd English edition.
      const wanted = new Set(author.monitorLanguages);
      const candidates = volumes.filter(
        (v) =>
          v.publishedYear != null &&
          v.publishedYear >= fromYear &&
          (wanted.size === 0 || wanted.has(v.language)),
      );

      const existing = await db
        .selectFrom("library_books")
        .select("google_volume_id as googleVolumeId")
        .where(
          "google_volume_id",
          "in",
          candidates.map((c) => c.volumeId),
        )
        .execute();
      const known = new Set(existing.map((b) => b.googleVolumeId));

      const addedTitles: string[] = [];
      for (const volume of candidates) {
        if (known.has(volume.volumeId)) continue;
        const result = await addBookFromVolume({
          volumeId: volume.volumeId,
          kinds: normalizeKinds(author.monitorEditionKinds),
          bookQualityProfileId: author.bookQualityProfileId,
          monitored: true,
        });
        if (result.added && result.created) {
          addedTitles.push(volume.title);
        } else if (!result.added) {
          console.warn(
            `[checkAuthorReleases] could not add "${volume.title}": ${result.reason}`,
          );
        }
      }

      await touch(db, "authors")
        .set({ last_checked_at: new Date() })
        .where("id", "=", author.id)
        .returning("id")
        .executeTakeFirstOrThrow();

      if (addedTitles.length > 0) {
        await notifyAdminsAuthorNewReleases(
          author.googleAuthorName,
          addedTitles,
        );
      }
    } catch (e) {
      console.warn(
        `[checkAuthorReleases] failed for author ${author.id} ("${author.googleAuthorName}"):`,
        e,
      );
    }
  }
}
