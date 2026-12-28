import type { ExpressionBuilder } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import type { DB } from "@rawkoon/api/db/types";

/** The book count is a correlated subquery; Postgres returns it as a bigint. */
const bookLinkCount = (eb: ExpressionBuilder<DB, "authors">) =>
  eb
    .selectFrom("book_authors")
    .select(eb.fn.countAll().as("n"))
    .whereRef("book_authors.author_id", "=", "authors.id")
    .as("bookLinks");

const authorSelection = (eb: ExpressionBuilder<DB, "authors">) =>
  [
    "authors.id",
    "authors.google_author_name as googleAuthorName",
    "authors.sort_name as sortName",
    "authors.image_url as imageUrl",
    "authors.bio",
    "authors.monitored",
    "authors.monitor_from as monitorFrom",
    "authors.monitor_edition_kinds as monitorEditionKinds",
    "authors.monitor_languages as monitorLanguages",
    "authors.book_quality_profile_id as bookQualityProfileId",
    "authors.last_checked_at as lastCheckedAt",
    bookLinkCount(eb),
  ] as const;

export type AuthorRecord = {
  id: number;
  googleAuthorName: string;
  sortName: string | null;
  imageUrl: string | null;
  bio: string | null;
  monitored: boolean;
  monitorFrom: Date | null;
  monitorEditionKinds: string[];
  monitorLanguages: string[];
  bookQualityProfileId: number | null;
  lastCheckedAt: Date | null;
  _count: { bookLinks: number };
};

type AuthorSelected = Omit<AuthorRecord, "_count"> & { bookLinks: unknown };

const toRecord = ({ bookLinks, ...row }: AuthorSelected): AuthorRecord => ({
  ...row,
  _count: { bookLinks: Number(bookLinks) },
});

export type AuthorMonitoringUpdate = {
  monitored?: boolean;
  monitorFrom?: Date | null;
  monitorEditionKinds?: string[];
  monitorLanguages?: string[];
  bookQualityProfileId?: number | null;
};

export const listAuthors = async (): Promise<AuthorRecord[]> =>
  (
    await db
      .selectFrom("authors")
      .select(authorSelection)
      // Monitored first — the list's job is to show what is being watched.
      .orderBy("authors.monitored", "desc")
      .orderBy("authors.sort_name", "asc")
      .execute()
  ).map(toRecord);

export const searchAuthorsByName = async (q: string): Promise<AuthorRecord[]> =>
  (
    await db
      .selectFrom("authors")
      .select(authorSelection)
      .where("authors.google_author_name", "ilike", `%${q}%`)
      .orderBy("authors.monitored", "desc")
      .orderBy("authors.sort_name", "asc")
      .limit(50)
      .execute()
  ).map(toRecord);

export const findAuthorMonitorState = async (id: number) =>
  (await db
    .selectFrom("authors")
    .select([
      "authors.id",
      "authors.monitored",
      "authors.monitor_from as monitorFrom",
    ])
    .where("authors.id", "=", id)
    .executeTakeFirst()) ?? null;

export const updateAuthorMonitoring = async (
  id: number,
  update: AuthorMonitoringUpdate,
): Promise<AuthorRecord> => {
  const fields = {
    ...(update.monitored !== undefined ? { monitored: update.monitored } : {}),
    ...(update.monitorFrom !== undefined
      ? { monitor_from: update.monitorFrom }
      : {}),
    ...(update.monitorEditionKinds !== undefined
      ? { monitor_edition_kinds: update.monitorEditionKinds }
      : {}),
    ...(update.monitorLanguages !== undefined
      ? { monitor_languages: update.monitorLanguages }
      : {}),
    ...(update.bookQualityProfileId !== undefined
      ? { book_quality_profile_id: update.bookQualityProfileId }
      : {}),
  };
  // An empty update left updated_at alone in Prisma but still threw on a missing row.
  if (Object.keys(fields).length === 0) {
    return toRecord(
      await db
        .selectFrom("authors")
        .select(authorSelection)
        .where("authors.id", "=", id)
        .executeTakeFirstOrThrow(),
    );
  }
  return toRecord(
    await touch(db, "authors")
      .set(fields)
      .where("authors.id", "=", id)
      .returning(authorSelection)
      .executeTakeFirstOrThrow(),
  );
};
