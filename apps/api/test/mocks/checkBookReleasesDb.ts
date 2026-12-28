import { fakeTables } from "./kysely";

type Edition = { id: number; searchAttempts: number; book: { title: string } };
type UpgradeEdition = {
  id: number;
  files: { format: string; audioBitrate?: number | null }[];
  bookQualityProfile: {
    allowedFormats: string[];
    cutoffFormat: string | null;
  } | null;
};

/** Kysely answers for the book sweep: wanted editions, upgradable editions and the edition updates it records. */
export function checkBookReleasesDb(state: {
  booksEnabled: boolean;
  wanted: Edition[];
  upgradable: UpgradeEdition[];
  editionUpdates: Array<{
    where: { id: number };
    data: Record<string, unknown>;
  }>;
}) {
  return fakeTables({
    "select app_settings": () => ({ books_enabled: state.booksEnabled }),
    "select book_editions": (q) =>
      q.where.status === "downloaded"
        ? state.upgradable.map((e) => ({
            id: e.id,
            book_quality_profile_id: e.bookQualityProfile ? e.id : null,
          }))
        : state.wanted.map((e) => ({
            id: e.id,
            searchAttempts: e.searchAttempts,
            bookTitle: e.book.title,
          })),
    "select book_files": () =>
      state.upgradable.flatMap((e) =>
        e.files.map((f) => ({
          edition_id: e.id,
          format: f.format,
          audioBitrate: f.audioBitrate ?? null,
        })),
      ),
    "select book_quality_profiles": () =>
      state.upgradable.flatMap((e) =>
        e.bookQualityProfile
          ? [
              {
                id: e.id,
                allowedFormats: e.bookQualityProfile.allowedFormats,
                cutoffFormat: e.bookQualityProfile.cutoffFormat,
              },
            ]
          : [],
      ),
    "update book_editions": (q) => {
      state.editionUpdates.push({
        where: { id: Number(q.where.id) },
        data: {
          searchAttempts: q.values.search_attempts,
          status: q.values.status,
        },
      });
      return { id: Number(q.where.id) };
    },
  });
}
