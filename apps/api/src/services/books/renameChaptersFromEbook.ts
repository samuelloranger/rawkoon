import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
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
    const audiobook = await db.orm.public.BookEdition.where({
      bookId,
      kind: "audiobook",
    })
      .select("id")
      .include("chapters", (c) =>
        c
          .select("id", "title", "startSecs", "endSecs")
          .orderBy((ch) => ch.index.asc()),
      )
      .first();
    if (!audiobook) return false;
    const { chapters } = audiobook;
    if (!hasPlaceholderTitles(chapters.map((c) => c.title))) return false;

    const names = await ebookChapterNames(
      audiobook.id,
      chapters.map((c) => c.endSecs - c.startSecs),
    );
    if (!names) return false;

    // Titles only: offsets and row ids stay, so cached manifests and positions remain valid.
    await db.transaction(async (tx) => {
      for (const [i, c] of chapters.entries()) {
        requireRow(
          await tx.orm.public.BookChapter.whereUnique({ id: c.id }).updateFirst(
            { title: names[i]! },
          ),
        );
      }
    });
    return true;
  } catch (e) {
    // Naming is cosmetic: it must never fail the ebook import that triggered it.
    console.warn(`[renameChaptersFromEbook] book ${bookId}:`, e);
    return false;
  }
}
