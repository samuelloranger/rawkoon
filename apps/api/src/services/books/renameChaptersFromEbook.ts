import { db } from "@rawkoon/api/db/kysely";
import { ebookChapterNames } from "@rawkoon/api/services/books/ebookChapterNames";
import {
  numberedChapterTitle,
  titlesAreUninformative,
} from "@rawkoon/api/services/books/registerBookChapters";

/** Titles nothing has named yet: all the same, or the "Chapter N" fallback (container atoms that literally read "Chapter N" count too). */
export const hasPlaceholderTitles = (titles: string[]): boolean =>
  titles.length > 1 &&
  (titlesAreUninformative(titles) ||
    titles.every((t, i) => t === numberedChapterTitle(i)));

/** Once a book's epub lands, names its audiobook's placeholder chapters from it; true when titles changed. */
export async function renameAudiobookChaptersFromEbook(
  bookId: number,
): Promise<boolean> {
  try {
    const audiobook = await db
      .selectFrom("book_editions")
      .select("id")
      .where("book_id", "=", bookId)
      .where("kind", "=", "audiobook")
      .executeTakeFirst();
    if (!audiobook) return false;
    const chapters = await db
      .selectFrom("book_chapters")
      .select(["id", "title", "start_secs as startSecs", "end_secs as endSecs"])
      .where("edition_id", "=", audiobook.id)
      .orderBy("index", "asc")
      .execute();
    if (!hasPlaceholderTitles(chapters.map((c) => c.title))) return false;

    const names = await ebookChapterNames(
      audiobook.id,
      chapters.map((c) => c.endSecs - c.startSecs),
    );
    if (!names) return false;

    // Titles only: offsets and row ids stay, so cached manifests and positions remain valid.
    await db.transaction().execute(async (trx) => {
      for (const [i, c] of chapters.entries()) {
        await trx
          .updateTable("book_chapters")
          .set({ title: names[i]! })
          .where("id", "=", c.id)
          .returning("id")
          .executeTakeFirstOrThrow();
      }
    });
    return true;
  } catch (e) {
    // Naming is cosmetic: it must never fail the ebook import that triggered it.
    console.warn(`[renameChaptersFromEbook] book ${bookId}:`, e);
    return false;
  }
}
